<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { mdiChevronRight, mdiCheck } from '@mdi/js';
import Sheet from '@/components/Sheet.vue';
import SelectRow from './SelectRow.vue';
import SharedControlSwitch from './SharedControlSwitch.vue';
import { Button } from '@ui-sdk/vue/button';
import { Input } from '@ui-sdk/vue/input';
import type { Device, SceneUpsertPayload, SensorDevice } from '@/api/types';
import ConfirmationDialog from '@/components/ConfirmationDialog.vue';
import MdiIcon from '@/components/MdiIcon.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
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
const configured = computed(() => filters.value.filter(d => d.filter_threshold != null));
const visible = ref(false);
defineExpose({ open, hasRules: computed(() => Boolean(configured.value.length || vacancyScenes.value.length)) });
const changed = computed(() => filterAlias.value &&
  (!filter.value || (filter.value.filter_threshold ?? null) !== previous.value));
const canRemove = computed(() => previous.value !== null && filter.value && !changed.value
  && connection.wsStatus === 'connected' && !connection.usingCachedSnapshot && !connection.awaitingSnapshot);
const canSave = computed(() => draft(false) !== null);

function roomName(device: Device) { return rooms.roomById(device.room)?.name ?? device.room ?? '未分配'; }
function filterName(device: SensorDevice) {
  const parent = device.parent && devices.byAlias[device.parent];
  return parent ? parent.name + '滤芯' : device.name.replace(/滤芯剩余.*$/, '滤芯');
}
function sensorLabel(device: Device) {
  return sensors.value.some(d => d !== device && d.name === device.name)
    ? device.name + ' · ' + roomName(device) : device.name;
}
function label(device: Device) { return roomName(device) + ' · ' + device.name; }
function chooseSensor(alias: string) {
  sensorAlias.value = alias;
  name.value = sensor.value ? (roomName(sensor.value).slice(0, 36).replace(/[a-z0-9]$/i, '$& ') + '无人关灯') : '';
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
  visible.value = true;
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
      kind: 'vacancy', title: '启用“' + name.value.trim() + '”？', confirmLabel: '确认保存并启用',
      description: label(device) + '没有人 ' + wait + ' 分钟后，关闭'
        + targets.map(d => d.name).join('、') + '。现在不会关灯。',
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
    description: remove ? '全家都不再收到提醒。' : label(device) + '剩余 ' + value + '% 或更少时提醒全家。',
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
    }
    visible.value = false;
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存失败，请稍后再试';
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <div v-for="item in vacancyScenes" :key="item.id" class="list-row">
    <RouterLink class="list-name" :to="{ name: 'scenes', query: { edit: item.id } }">{{ item.name }}</RouterLink>
    <SharedControlSwitch kind="场景自动执行" :name="item.name" :checked="!!item.auto?.enabled"
      :disabled="!connected" @change="scenes.setAutoEnabled(item, $event)" />
  </div>
  <button v-for="item in configured" :key="item.alias" class="list-row filter-row" @click="open('filter', item.alias)">
    <span class="list-name">{{ filterName(item) }}低于 {{ item.filter_threshold }}%</span><MdiIcon :path="mdiChevronRight" />
  </button>
  <Sheet v-if="active" v-model:open="visible" :title="active === 'vacancy' ? '没人时关灯' : '滤芯提醒'" @closed="active = null">
      <form id="template-draft" :aria-label="active === 'vacancy' ? '无人关灯草稿' : '滤芯提醒草稿'"
        :aria-busy="pending" @submit.prevent="review = draft(false)">
        <p v-if="!connected" role="status">等待设备同步，暂时无法启用。</p>
        <template v-if="active === 'vacancy'">
          <p v-if="!sensors.length">需要在线的人体存在传感器。只检测移动的传感器无法判断静坐的人是否离开。</p>
          <template v-else>
            <SelectRow label="传感器" :value="sensorAlias" :disabled="pending" required
                @change="chooseSensor(($event.target as HTMLSelectElement).value)">
                <option v-if="!sensor" value="" disabled>请选择传感器</option>
                <option v-for="d in sensors" :key="d.alias" :value="d.alias">{{ sensorLabel(d) }}</option>
              </SelectRow>
            <p v-if="alreadySet">此传感器已设置无人关灯。</p>
            <template v-else-if="sensor">
              <div class="fields">
                <label>场景名称
                  <Input class="field" v-model="name" :disabled="pending" required maxlength="40" />
                </label>
                <label>持续无人（分钟）
                  <input class="field" v-model.number="minutes" type="number" inputmode="numeric" required min="1"
                    max="1440" step="1" :disabled="pending" />
                </label>
              </div>
              <fieldset v-if="lights.length">
                <legend>选择要关闭的灯</legend>
                <div class="targets">
                  <label class="list-row" v-for="d in lights" :key="d.alias">
                    <input v-model="selected" type="checkbox" :value="d.alias"
                      :disabled="pending || (!d.available && !selected.includes(d.alias))" />
                    <span class="check"><MdiIcon v-if="selected.includes(d.alias)" :path="mdiCheck" /></span>
                    {{ d.name }}{{ d.available ? '' : '（离线）' }}
                  </label>
                </div>
              </fieldset>
              <p v-else>这个房间没有可关闭的灯。</p>
              <p v-if="selected.some(alias => !lights.some(d => d.alias === alias && d.available))" role="alert">
                有灯已离线或移出房间。<Button type="button" @click="selected = []">重新选择</Button>
              </p>
              <p v-else-if="lights.length">有人回来就取消计时。</p>
            </template>
          </template>
        </template>
        <template v-else>
          <p v-if="!filters.length">需要能上报滤芯剩余百分比的传感器，请检查设备是否在线。</p>
          <template v-else>
            <div class="fields">
              <SelectRow label="滤芯传感器" :value="filterAlias" :disabled="pending" required
                @change="chooseFilter(($event.target as HTMLSelectElement).value)">
                <option v-if="!filter" value="" disabled>请选择滤芯</option>
                  <option v-for="d in filters" :key="d.alias" :value="d.alias">{{ label(d) }}</option>
                </SelectRow>
              <label>提醒阈值（%）
                <input class="field" v-model.number="threshold" type="number" inputmode="numeric" required min="0"
                  max="100" step="1" :disabled="pending" />
              </label>
            </div>
            <p v-if="changed && !pending" role="alert">
              家人已修改提醒或设备已变化，请重新核对。
              <Button type="button" @click="chooseFilter(filter?.alias ?? filters[0].alias)">重新载入提醒</Button>
            </p>
            <p v-else-if="connected && filter && filterLevel(filter) === null">暂时无法读取剩余百分比。</p>
          </template>
        </template>
        <p v-if="error" role="alert">{{ error }}</p>
        <Button v-if="active === 'filter' && previous !== null" type="button" class="list-row list-error"
          :disabled="!canRemove || pending" @click="review = draft(true)">关闭提醒</Button>
      </form>
    <template #footer>
      <button v-if="active === 'filter' ? filters.length : sensor && !alreadySet && lights.length"
        type="submit" form="template-draft" :disabled="!canSave || pending">{{ pending ? '保存中…' : '核对设置' }}</button>
    </template>
    <ConfirmationDialog v-if="review" :title="review.title" :description="review.description"
      :confirm-label="review.confirmLabel" :positive="review.kind === 'vacancy' || review.threshold !== null"
      @answer="save" />
  </Sheet>
</template>

<style scoped>
legend { padding: 0; }
.list-name { flex: 1; text-decoration: none; color: inherit; padding-block: 16px; }
.filter-row svg, form p { color: var(--color-ink-muted); }
form, .fields { display: grid; gap: 14px; font-size: 17px; }
form p { font-size: 15px; color: var(--ink-muted-float); }
form [role=alert] { color: var(--color-danger); }
.field { margin-top: 6px; }
fieldset { margin: 0; border: 0; padding: 0; min-width: 0; }
input[type=checkbox] { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.check { flex: none; display: grid; place-items: center; width: 24px; height: 24px; border-radius: 8px; box-shadow: inset 0 0 0 1.5px var(--ring-off); }
:checked + .check { background: var(--color-ink); color: var(--color-accent-ink); }
:focus-visible + .check { outline: 2px solid currentColor; outline-offset: 3px; }
:disabled + .check { opacity: .45; }
</style>
