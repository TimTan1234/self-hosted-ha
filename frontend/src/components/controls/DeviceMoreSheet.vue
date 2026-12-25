<script setup lang="ts">
import { computed, defineAsyncComponent, ref, toRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { mdiCar, mdiChevronRight, mdiDeleteOutline, mdiPencilOutline, mdiStarOutline, mdiDevices, mdiOpenInNew, mdiEvStation } from '@mdi/js';
import type { Device } from '@/api/types';
import { ApiHttpError, setMainDevice } from '@/api/http';
import { useDevicesStore } from '@/stores/devices';
import { useDiscoveryStore } from '@/stores/discovery';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';
import { sanitizeHttpUrl, useUiStore } from '@/stores/ui';
import { formatRemoveConflictMessage } from '@/utils/discovery';
import MdiIcon from '../MdiIcon.vue';
import Sheet from '../Sheet.vue';
import ConfirmationDialog from '../ConfirmationDialog.vue';
import DeviceMetaBar from './DeviceMetaBar.vue';
import AttachedEntitiesCard from './AttachedEntitiesCard.vue';
import DeviceControlSources from './DeviceControlSources.vue';

const DeviceRenameDialog = defineAsyncComponent(
  () => import('@/components/controls/DeviceRenameDialog.vue'),
);

const props = defineProps<{ device: Device; trigger?: HTMLElement; vehicle?: Device }>();
const moreOpen = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ removed: [] }>();
const device = toRef(props, 'device');
const route = useRoute();
const router = useRouter();
const devicesStore = useDevicesStore();
const discoveryStore = useDiscoveryStore();
const roomsStore = useRoomsStore();
const scenesStore = useScenesStore();
const schedulesStore = useSchedulesStore();
const ui = useUiStore();
const consoleUrl = computed(() => device.value.type === 'ev_charger' && sanitizeHttpUrl(ui.chargerConsoleUrl));
const renameButton = ref<HTMLElement>();
const renameOpen = ref(false);
const renameMounted = ref(false);
const removeOpen = ref(false);
const removing = ref(false);
const removeError = ref('');
const settingMain = ref(false);

const parentDevice = computed(() => {
  const parentAlias = device.value.parent;
  if (!parentAlias) return null;
  return devicesStore.byAlias[parentAlias] ?? null;
});
function openRemoveDialog(): void {
  removeError.value = '';
  removeOpen.value = true;
}

async function confirmRemove(): Promise<void> {
  if (removing.value) return;
  removing.value = true;
  removeError.value = '';
  try {
    await devicesStore.removeDevice(device.value.alias);
    removeOpen.value = false;
    ui.pushToast('设备已移除', 'success');
    emit('removed');
    moreOpen.value = false;
  } catch (err) {
    if (err instanceof ApiHttpError && err.status === 409) {
      removeError.value = formatRemoveConflictMessage(err.detail, {
        sceneName: (id) => scenesStore.scenes.find((s) => s.id === id)?.name ?? id,
        scheduleName: (id) => schedulesStore.displayName(id),
        roomName: (id) => roomsStore.roomById(id)?.name ?? id,
      });
    } else {
      removeError.value = err instanceof Error ? err.message : '移除设备失败';
    }
  } finally {
    removing.value = false;
  }
}

function openParentDevice(): void {
  if (!parentDevice.value) return;
  void router.push({
    name: 'device',
    params: { alias: parentDevice.value.alias },
    query: route.query,
  });
}

async function handleSetMain(): Promise<void> {
  if (settingMain.value) return;
  settingMain.value = true;
  try {
    await setMainDevice(device.value.alias);
  } catch (err) {
    if (err instanceof ApiHttpError && err.status === 503 && err.code === 'discovery_not_ready') {
      ui.pushToast('设备扫描尚未完成，请稍后再试', 'warning');
    } else {
      ui.pushToast(err instanceof Error ? err.message : '设为主卡片失败', 'error');
    }
  } finally {
    settingMain.value = false;
  }
}

</script>

<template>
  <Sheet v-model:open="moreOpen" :title="device.name" :trigger="trigger">
    <template #action>
      <button ref="renameButton" class="detail-round" aria-label="编辑设备名称" @click="renameMounted = renameOpen = true">
        <MdiIcon :path="mdiPencilOutline" :size="24" />
      </button>
    </template>
    <div>
      <DeviceMetaBar :device="device" />
      <button v-if="vehicle" class="list-row" @click="moreOpen = false; router.push({ name: 'device', params: { alias: vehicle.alias }, query: route.query })">
        <MdiIcon :path="mdiCar" />车辆<MdiIcon class="list-end" :path="mdiChevronRight" />
      </button>
      <button class="list-row" @click="($event.currentTarget as HTMLElement).focus(); ui.favoritesOpen = true">
        <MdiIcon :path="mdiStarOutline" />常用设备<MdiIcon class="list-end" :path="mdiChevronRight" />
      </button>
      <button v-if="parentDevice" class="list-row" @click="openParentDevice">
        <MdiIcon :path="mdiDevices" /><span class="list-name">属于 {{ parentDevice.name }}</span>
        <MdiIcon class="list-end" :path="mdiChevronRight" />
      </button>
      <button v-if="parentDevice && discoveryStore.isAdmin" class="list-row" :disabled="settingMain" @click="handleSetMain">
        <MdiIcon :path="mdiStarOutline" />{{ settingMain ? '设置中…' : '设为主卡片' }}
      </button>
      <AttachedEntitiesCard :device="device" />
      <DeviceControlSources :alias="device.alias" />
      <a v-if="consoleUrl" class="list-row" :href="consoleUrl" target="_blank" rel="noopener noreferrer">
        <MdiIcon :path="mdiEvStation" />充电桩控制台<MdiIcon class="list-end" :path="mdiOpenInNew" />
      </a>
      <button v-if="device.discovered && discoveryStore.isAdmin" class="list-row list-error" @click="openRemoveDialog">
        <MdiIcon :path="mdiDeleteOutline" />从系统移除
      </button>
    </div>
  </Sheet>

  <DeviceRenameDialog :trigger="renameButton" v-if="renameMounted" v-model:open="renameOpen" :device="device" @closed="renameMounted = false" />

  <ConfirmationDialog v-if="removeOpen" :title="'移除“' + device.name + '”？'"
    description="可以在“添加设备”里重新加回来。"
    :confirm-label="removing ? '移除中…' : '确认移除'" :disabled="removing"
    @answer="$event ? confirmRemove() : !removing && (removeOpen = false)">
    <p v-if="removeError" class="list-error" role="alert">{{ removeError }}</p>
  </ConfirmationDialog>
</template>
