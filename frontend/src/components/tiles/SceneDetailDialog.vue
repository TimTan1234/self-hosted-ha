<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import { mdiPencilOutline } from '@mdi/js';
import type { Scene } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { useScenesStore } from '@/stores/scenes';
import { failureDetail, failureLabel } from '@/utils/actionResult';
import { formatSceneAutoSummary } from '@/utils/sceneAuto';
import Sheet from '../Sheet.vue';
import MdiIcon from '../MdiIcon.vue';
import SceneActionSummary from '../controls/SceneActionSummary.vue';

const SceneEditorSheet = defineAsyncComponent(() => import('../controls/SceneEditorSheet.vue'));
const props = defineProps<{ scene: Scene; running: boolean; disabled: boolean }>();
const open = defineModel<boolean>('open', { default: false });
const emit = defineEmits<{ run: []; closed: [] }>();
const scenes = useScenesStore();
const devices = useDevicesStore();
const editing = ref(false);
const editorMounted = ref(false);
const updating = ref(false);
async function toggle(enabled: boolean) {
  updating.value = true;
  try { await scenes.setAutoEnabled(props.scene, enabled); }
  finally { updating.value = false; }
}
const rows = computed(() => {
  const { id, actions, last_run } = props.scene;
  const live = scenes.lastResults[id];
  const results = [...(live?.results ?? last_run?.failures ?? [])];
  return actions.map(action => {
    const index = results.findIndex(r => r.alias === action.device && (!r.action || r.action === action.action));
    const item = index < 0 ? undefined : results.splice(index, 1)[0];
    let failure = '';
    if (item && (!('ok' in item) || !item.ok || item.superseded)) {
      const error = 'superseded' in item && item.superseded ? 'superseded' : item.error;
      const message = 'message' in item ? item.message : null;
      failure = failureLabel(error, message) + ' · ' + failureDetail(error, devices.byAlias, error ? null : message);
    }
    return { action, failure };
  });
});
</script>

<template>
  <Sheet v-model:open="open" :title="scene.name" @closed="emit('closed')">
    <template #action>
      <button class="detail-round" aria-label="编辑场景" @click="editorMounted = editing = true"><MdiIcon :path="mdiPencilOutline" /></button>
    </template>
    <div class="list-group">
      <span class="sr-only">共 {{ rows.length }} 项联动动作</span>
      <template v-for="(row, i) in rows" :key="i">
        <RouterLink v-if="row.failure && devices.byAlias[row.action.device]" class="list-row"
          :to="{ name: 'device', params: { alias: row.action.device } }">
          <SceneActionSummary v-bind="row" compact />
        </RouterLink>
        <div v-else class="list-row"><SceneActionSummary v-bind="row" compact /></div>
      </template>
      <p v-if="!rows.length">该场景未配置设备动作</p>
      <label v-if="scene.auto" class="list-row">
        <span>自动执行<span class="list-sub">{{ formatSceneAutoSummary(scene.auto, devices.byAlias) }}</span><span v-if="scene.auto_status?.last_result === 'error'" class="list-sub list-error">{{ failureDetail(scene.auto_status.last_error, devices.byAlias) }}</span></span>
        <Switch class="sdk-switch list-end" aria-label="自动执行" :checked="scene.auto.enabled" :disabled="disabled || updating"
          @checked-change="toggle"><SwitchThumb /></Switch>
      </label>
    </div>
    <SceneEditorSheet v-if="editorMounted" v-model:open="editing" :scene="scene" @closed="editorMounted = false" />
    <template #footer>
      <button :disabled="running || disabled" :aria-busy="running" aria-label="执行" @click="emit('run')">
        <span v-if="running" class="spinner" /><template v-else>执行</template>
      </button>
    </template>
  </Sheet>
</template>

<style scoped>
.spinner { display: inline-block; width: 24px; height: 24px; border: 3px solid; border-right-color: transparent; border-radius: 50%; animation: rotate 1s linear infinite; }
@keyframes rotate { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; opacity: .7; } }
</style>
