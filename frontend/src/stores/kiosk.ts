import { defineStore } from 'pinia';
import { ref } from 'vue';
import {
  deleteWallpaper as apiDeleteWallpaper,
  getKioskLayout as apiGetKioskLayout,
  getWallpapers as apiGetWallpapers,
  putKioskLayout as apiPutKioskLayout,
  resetKioskLayout as apiResetKioskLayout,
  uploadWallpaper as apiUploadWallpaper,
} from '@/api/http';
import type { KioskLayout, KioskLayoutPayload, WallpaperItem } from '@/api/types';
import { resolveWallpaperMime, validateWallpaperFile } from '@/utils/kiosk';
import { useUiStore } from './ui';

export const useKioskStore = defineStore('kiosk', () => {
  const layoutsByRoom = ref<Record<string, KioskLayout>>({});
  const wallpapers = ref<WallpaperItem[]>([]);
  const wallpapersLoaded = ref(false);
  const wallpapersLoading = ref(false);
  const loadingRooms = ref<Record<string, boolean>>({});
  const editMode = ref(false);

  const inFlightLayouts = new Map<string, Promise<KioskLayout>>();
  let inFlightWallpapers: Promise<WallpaperItem[]> | null = null;

  function layoutForRoom(roomId: string | null | undefined): KioskLayout | undefined {
    if (!roomId) return undefined;
    return layoutsByRoom.value[roomId];
  }

  function wallpaperById(id: string): WallpaperItem | undefined {
    return wallpapers.value.find((w) => w.id === id);
  }

  function applySnapshotLayouts(map: Record<string, KioskLayout>): void {
    layoutsByRoom.value = { ...map };
  }

  function applyWsLayout(room: string, layout: KioskLayout): void {
    layoutsByRoom.value = { ...layoutsByRoom.value, [room]: layout };
  }

  function setEditMode(active: boolean): void {
    editMode.value = active;
  }

  async function fetchLayout(room: string): Promise<KioskLayout> {
    const existing = inFlightLayouts.get(room);
    if (existing) return existing;

    loadingRooms.value = { ...loadingRooms.value, [room]: true };
    const promise = apiGetKioskLayout(room)
      .then((layout) => {
        layoutsByRoom.value = { ...layoutsByRoom.value, [room]: layout };
        return layout;
      })
      .finally(() => {
        inFlightLayouts.delete(room);
        const next = { ...loadingRooms.value };
        delete next[room];
        loadingRooms.value = next;
      });

    inFlightLayouts.set(room, promise);
    return promise;
  }

  async function saveLayout(room: string, body: KioskLayoutPayload): Promise<KioskLayout> {
    const updated = await apiPutKioskLayout(room, body);
    layoutsByRoom.value = { ...layoutsByRoom.value, [room]: updated };
    return updated;
  }

  async function resetLayout(room: string): Promise<KioskLayout> {
    const reset = await apiResetKioskLayout(room);
    layoutsByRoom.value = { ...layoutsByRoom.value, [room]: reset };
    return reset;
  }

  async function fetchWallpapers(force = false): Promise<WallpaperItem[]> {
    if (!force && inFlightWallpapers) return inFlightWallpapers;

    wallpapersLoading.value = true;
    const promise = apiGetWallpapers()
      .then((list) => {
        wallpapers.value = Array.isArray(list) ? list : [];
        wallpapersLoaded.value = true;
        return wallpapers.value;
      })
      .finally(() => {
        inFlightWallpapers = null;
        wallpapersLoading.value = false;
      });

    inFlightWallpapers = promise;
    return promise;
  }

  async function uploadWallpaperFile(file: File): Promise<WallpaperItem> {
    const err = validateWallpaperFile(file);
    if (err) {
      throw new Error(err);
    }
    const mime = resolveWallpaperMime(file);
    if (!mime) {
      throw new Error('仅支持 JPG、PNG 或 WebP 格式图片');
    }
    const item = await apiUploadWallpaper(file, mime, file.name);
    wallpapers.value = [...wallpapers.value.filter((w) => w.id !== item.id), item];
    wallpapersLoaded.value = true;
    return item;
  }

  async function removeWallpaper(id: string): Promise<void> {
    await apiDeleteWallpaper(id);
    wallpapers.value = wallpapers.value.filter((w) => w.id !== id);
    const updatedLayouts: Record<string, KioskLayout> = {};
    for (const [room, layout] of Object.entries(layoutsByRoom.value)) {
      if (layout.screensaver?.wallpapers.includes(id)) {
        updatedLayouts[room] = {
          ...layout,
          screensaver: {
            ...layout.screensaver,
            wallpapers: layout.screensaver.wallpapers.filter((w) => w !== id),
          },
        };
      } else {
        updatedLayouts[room] = layout;
      }
    }
    layoutsByRoom.value = updatedLayouts;
  }

  function handleDeviceRoomChanged(oldRoom: string | undefined, newRoom: string | undefined): void {
    const ui = useUiStore();
    const candidates = new Set<string>();
    if (oldRoom) candidates.add(oldRoom);
    if (newRoom) candidates.add(newRoom);
    for (const room of candidates) {
      const current = layoutsByRoom.value[room];
      const shouldRefresh = current ? !current.customized : ui.kioskMode && ui.kioskRoom === room;
      if (shouldRefresh) {
        void fetchLayout(room).catch(() => {});
      }
    }
  }

  function reset(): void {
    layoutsByRoom.value = {};
    wallpapers.value = [];
    wallpapersLoaded.value = false;
    wallpapersLoading.value = false;
    loadingRooms.value = {};
    editMode.value = false;
    inFlightLayouts.clear();
    inFlightWallpapers = null;
  }

  return {
    layoutsByRoom,
    wallpapers,
    wallpapersLoaded,
    wallpapersLoading,
    loadingRooms,
    editMode,
    layoutForRoom,
    wallpaperById,
    applySnapshotLayouts,
    applyWsLayout,
    setEditMode,
    fetchLayout,
    saveLayout,
    resetLayout,
    fetchWallpapers,
    uploadWallpaperFile,
    removeWallpaper,
    handleDeviceRoomChanged,
    reset,
  };
});
