import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { Room } from '@/api/types';

export const useRoomsStore = defineStore('rooms', () => {
  const rooms = ref<Room[]>([]);

  function setRooms(list: Room[]): void {
    rooms.value = list.map((room) => ({ ...room }));
  }

  function roomById(id: string): Room | undefined {
    return rooms.value.find((room) => room.id === id);
  }

  function clear(): void {
    rooms.value = [];
  }

  return {
    rooms,
    setRooms,
    roomById,
    clear,
  };
});
