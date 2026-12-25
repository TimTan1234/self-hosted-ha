<script setup lang="ts">
import { computed, watch } from 'vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { scheduleSummary } from '@/utils/actionSchema';
import { sceneImpact } from '@/utils/sceneImpact';
import ConfirmationDialog from './ConfirmationDialog.vue';
import { useScenesStore } from '@/stores/scenes';
import { useConnectionStore } from '@/stores/connection';
const scenes = useScenesStore();
const connection = useConnectionStore();
const devices = useDevicesStore();
const rooms = useRoomsStore();
const scene = computed(() => scenes.sceneById(scenes.review?.id ?? ''));
watch([scene, () => connection.controlsBlocked], ([current, blocked]) => {
  if (!current || blocked) scenes.review = null;
}, { immediate: true });
const groups = computed(() => {
  const byRoom = new Map<string, { name: string; action: string; status: string }[]>();
  for (const action of scene.value?.actions ?? []) {
    const d = devices.byAlias[action.device];
    const room = d?.room ?? '';
    if (!byRoom.has(room)) byRoom.set(room, []);
    byRoom.get(room)!.push({
      name: d?.name ?? '设备已移除',
      action: scheduleSummary(action, devices.byAlias, {}, action.device),
      status: sceneImpact(action, d, !devices.isDeviceOffline(action.device) && !devices.isDevicePending(action.device)),
    });
  }
  return [...byRoom].map(([room, items]) => ({ room, name: rooms.roomById(room)?.name || '位置未知', items }));
});
</script>

<template>
  <ConfirmationDialog v-if="scenes.review" positive :title="'执行“' + scenes.review.name + '”？'"
    description="其他房间的设备也会变化。" confirm-label="执行" :agent-confirm="'执行跨房间场景' + scenes.review.name"
    :disabled="connection.controlsBlocked || !scene" @answer="$event ? scenes.confirmReview() : scenes.review = null">
      <div class="review-rooms" tabindex="0" role="region" aria-label="受影响的房间">
        <section v-for="group in groups" :key="group.room">
          <h3>{{ group.name }}</h3>
          <ol>
            <li v-for="(item, i) in group.items" :key="i">
              <span class="list-name">{{ item.name }}<span>{{ item.action }}</span></span>
              <strong :class="{ unknown: item.status === '无法确认' }">{{ item.status }}</strong>
            </li>
          </ol>
        </section>
      </div>
  </ConfirmationDialog>
</template>

<style scoped>
.review-rooms { overflow: auto; overscroll-behavior: contain; outline-offset: -2px; }
h3, strong { font-size: 15px; font-weight: 500; color: var(--color-ink-muted); }
section + section { margin-top: 10px; }
li { display: flex; align-items: center; gap: 12px; min-height: 48px; font-size: 17px; }
li + li { border-top: 1px solid var(--color-border); }
.list-name span { margin-left: 12px; color: var(--color-ink-muted); }
strong { flex: none; margin-left: auto; }
.unknown { color: var(--color-danger); }
ol { padding: 0; list-style: none; }
</style>
