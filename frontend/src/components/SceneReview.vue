<script setup lang="ts">
import { computed, watch } from 'vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { formatActionChinese } from '@/utils/deviceMeta';
import { sceneImpact } from '@/utils/sceneImpact';
import { Dialog, DialogBackdrop, DialogContent, DialogTitle, DialogDescription } from '@ui-sdk/vue/dialog';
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
      name: d?.name ?? '设备已移除', action: formatActionChinese(action.action, action.params, d?.type),
      status: sceneImpact(action, d, !devices.isDeviceOffline(action.device) && !devices.isDevicePending(action.device)),
    });
  }
  return [...byRoom].map(([room, items]) => ({ room, name: rooms.roomById(room)?.name || '位置未知', items }));
});
</script>

<template>
  <Dialog :open="!!scenes.review" @update:open="open => { if (!open) scenes.review = null }">
    <DialogBackdrop class="review-backdrop" />
    <DialogContent class="review-panel">
      <DialogTitle>确认执行「{{ scenes.review?.name }}」？</DialogTitle>
      <DialogDescription>请核对影响范围，确认其他家人没有在使用这些设备。</DialogDescription>
      <div class="review-rooms" tabindex="0" role="region" aria-label="受影响的房间">
        <section v-for="group in groups" :key="group.room">
          <h3>{{ group.name }}</h3>
          <ol>
            <li v-for="(item, i) in group.items" :key="i">
              <span>{{ item.name }} · {{ item.action }}</span>
              <strong :class="{ unknown: item.status === '无法确认' }">{{ item.status }}</strong>
            </li>
          </ol>
        </section>
      </div>
      <footer>
        <button autofocus @click="scenes.review = null">取消</button>
        <button :data-agent-confirm="'执行跨房间场景' + scenes.review?.name" :disabled="connection.controlsBlocked || !scene" @click="scenes.confirmReview()">确认执行</button>
      </footer>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.review-backdrop { position: fixed; inset: 0; background: #080f17aa; z-index: 1500; }
.review-panel {
  position: fixed; z-index: 1501; top: 50%; left: 50%; transform: translate(-50%, -50%);
  width: min(520px, 94vw); padding: 28px; border-radius: 22px;
  background: var(--color-surface-elevated); color: var(--color-ink);
  display: grid; gap: 16px; max-height: 90dvh; grid-template-rows: auto auto minmax(0, 1fr) auto;
}
.review-rooms { overflow: auto; overscroll-behavior: contain; padding: 2px; }
h3 { font-size: 16px; margin-top: 12px; overflow-wrap: anywhere; }
li { display: flex; justify-content: space-between; gap: 10px; font-size: 15px; }
strong { font-weight: 500; flex: none; color: var(--color-ink-muted); }
.unknown { color: var(--color-danger); }
ol { padding: 0; list-style: none; }
li { padding: 10px 0; border-bottom: 1px solid var(--color-border); overflow-wrap: anywhere; }
footer { display: flex; gap: 12px; }
button { border: 0; flex: 1; min-height: 48px; border-radius: 12px; background: var(--color-bg); }
button:last-child { background: var(--color-accent); color: var(--color-accent-ink); }
</style>
