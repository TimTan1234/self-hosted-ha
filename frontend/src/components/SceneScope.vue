<script setup lang="ts">
import { computed } from 'vue';
import type { Scene } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { formatActionChinese } from '@/utils/deviceMeta';

const props = defineProps<{ scene: Scene }>();
const devices = useDevicesStore();
const rooms = useRoomsStore();

const scope = computed(() => {
  const groups = new Map<string, { name: string; items: string[] }>();
  const targets = new Set<string>();
  const unavailable = new Set<string>();
  for (const a of props.scene.actions) {
    const device = devices.byAlias[a.device];
    const id = device?.room ?? '';
    const name = rooms.roomById(id)?.name ?? (id || '位置未知');
    const group = groups.get(id) ?? { name, items: [] };
    const offline = devices.isDeviceOffline(a.device);
    targets.add(a.device);
    if (offline) unavailable.add(a.device);
    const action = formatActionChinese(a.action, a.params, device?.type);
    group.items.push((device?.name ?? a.device) + '　' + action + (offline ? '（不可用）' : ''));
    groups.set(id, group);
  }
  const list = [...groups.values()];
  return {
    list, count: targets.size, unavailable: unavailable.size,
    names: list.map(g => g.name).join('、'),
  };
});
</script>

<template>
  <details class="scene-scope">
    <summary>
      <span class="locations">{{ scope.names || '没有设备' }}</span>
      <span>{{ scope.count }} 台设备</span>
      <span v-if="scope.unavailable" class="warning">{{ scope.unavailable }} 台不可用</span>
      <span class="expand">{{ scene.actions.length }} 项动作</span>
    </summary>
    <div v-for="(group, i) in scope.list" :key="i" class="room-actions">
      <strong>{{ group.name }}</strong>
      <ul>
        <li v-for="(item, index) in group.items" :key="index">{{ item }}</li>
      </ul>
    </div>
  </details>
</template>

<style scoped>
.scene-scope { color: var(--color-ink-muted); font-size: 14px; margin-top: 4px; }
summary {
  display: flex; align-items: center; gap: 6px 16px; flex-wrap: wrap;
  cursor: pointer; min-height: var(--touch-min); list-style: none;
}
summary::-webkit-details-marker { display: none; }
.locations { overflow-wrap: anywhere; }
.expand { color: var(--color-accent-text); }
.expand::after { content: ''; display: inline-block; width: 6px; height: 6px;
  margin: 0 0 3px 9px; border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); }
details[open] .expand::after { transform: rotate(225deg); margin-bottom: 0; }
.warning { color: var(--color-danger); }
.room-actions {
  display: grid; grid-template-columns: minmax(85px, 27%) 1fr; gap: 12px;
  padding: 10px 0; line-height: 1.8; border-top: 1px solid var(--color-border); overflow-wrap: anywhere;
}
strong { font-weight: 500; color: var(--color-ink); }
ul { padding: 0; margin: 0; list-style: none; }
</style>
