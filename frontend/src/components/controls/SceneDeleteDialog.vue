<script setup lang="ts">
import { ref } from 'vue';
import { ApiHttpError } from '@/api/http';
import type { Scene } from '@/api/types';
import { useSchedulesStore } from '@/stores/schedules';
import { useScenesStore } from '@/stores/scenes';
import ConfirmationDialog from '../ConfirmationDialog.vue';

const props = defineProps<{ scene: Scene }>();
const emit = defineEmits<{ close: []; deleted: [] }>();
const schedulesStore = useSchedulesStore();
const scenesStore = useScenesStore();
const deletingBusy = ref(false);
const deleteError = ref('');
const conflictScheduleIds = ref<string[]>([]);
function closeDeleteConfirm() {
  if (!deletingBusy.value) emit('close');
}
async function confirmDelete(): Promise<void> {
  const target = props.scene;
  if (!target || deletingBusy.value) return;
  deletingBusy.value = true;
  deleteError.value = '';
  conflictScheduleIds.value = [];
  try {
    await scenesStore.deleteScene(target.id, target.version);
    emit('deleted');
  } catch (err) {
    if (err instanceof ApiHttpError && err.status === 409) {
      const detail = err.detail as { message?: string; schedules?: unknown } | undefined;
      const ids = Array.isArray(detail?.schedules)
        ? detail.schedules.filter((x): x is string => typeof x === 'string')
        : [];
      conflictScheduleIds.value = ids;
      deleteError.value = '这些每周定时还在用它，请先修改或删除：';
      if (ids.length > 0 && !schedulesStore.loaded) {
        void schedulesStore.fetchSchedules().catch(() => {});
      }
    } else {
      deleteError.value = err instanceof Error ? err.message : '删除场景失败';
    }
  } finally {
    deletingBusy.value = false;
  }
}

</script>

<template>
  <ConfirmationDialog :title="'删除“' + scene.name + '”？'" :description="deleteError ? '' : '删除后不能恢复。'"
    :confirm-label="deletingBusy ? '删除中…' : '确认删除'" :disabled="deletingBusy"
    @answer="$event ? confirmDelete() : closeDeleteConfirm()">
    <div v-if="deleteError" class="conflict-box" role="alert">
      <p>{{ deleteError }}</p>
      <ul v-if="conflictScheduleIds.length" class="conflict-list">
        <li v-for="sid in conflictScheduleIds" :key="sid">
          {{ schedulesStore.displayName(sid) }}
          <span v-if="schedulesStore.displayName(sid) !== sid" class="conflict-id">
            ({{ sid }})
          </span>
        </li>
      </ul>
      <RouterLink
        v-if="conflictScheduleIds.length"
        to="/automations"
        class="conflict-link"
        @click="closeDeleteConfirm"
      >
        前往自动化页管理定时 →
      </RouterLink>
    </div>
  </ConfirmationDialog>
</template>

<style scoped>
.conflict-box { overflow: auto; color: var(--color-danger); }
.conflict-link { display: block; margin-top: 8px; color: var(--color-ink); }
</style>
