<script setup lang="ts">
import { ref, watch } from 'vue';
import { mdiCheck, mdiPlus, mdiDeleteOutline, mdiClockOutline, mdiImageOutline, mdiWeatherNight } from "@mdi/js";
import Sheet from "../Sheet.vue";
import SelectRow from "../controls/SelectRow.vue";
import ConfirmationDialog from "../ConfirmationDialog.vue";
import { timeOptions } from "@/utils/preferences";
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import type { KioskScreensaverConfig, WallpaperItem } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useKioskStore } from '@/stores/kiosk';
import {
  formatWallpaperUploadError,
  MAX_KIOSK_WALLPAPERS,
  validateWallpaperFile,
} from '@/utils/kiosk';

const props = defineProps<{
  screensaver: KioskScreensaverConfig;
}>();

const open = defineModel<boolean>('open', { default: false });

const emit = defineEmits<{
  'update:screensaver': [next: KioskScreensaverConfig];
}>();

const kioskStore = useKioskStore();

const fileInputRef = ref<HTMLInputElement | null>(null);
const uploadError = ref('');
const uploading = ref(false);
const confirmingDelete = ref<WallpaperItem | null>(null);
const deletingBusy = ref(false);
const refreshedOnceFor = new Set<string>();

watch(
  open,
  (isOpen) => {
    if (!isOpen) return;
    uploadError.value = '';
    void kioskStore.fetchWallpapers(true).catch((err) => {
      uploadError.value = err instanceof Error ? err.message : '加载照片失败';
    });
  },
  { immediate: true },
);

function updateConfig(patch: Partial<KioskScreensaverConfig>): void {
  emit('update:screensaver', {
    ...props.screensaver,
    ...patch,
    wallpapers: patch.wallpapers ? [...patch.wallpapers] : [...props.screensaver.wallpapers],
  });
}

function toggleWallpaperSelected(wid: string): void {
  uploadError.value = '';
  const cur = props.screensaver.wallpapers;
  if (cur.includes(wid)) {
    updateConfig({ wallpapers: cur.filter((id) => id !== wid) });
    return;
  }
  if (cur.length >= MAX_KIOSK_WALLPAPERS) {
    uploadError.value = `每个房间最多选择 ${MAX_KIOSK_WALLPAPERS} 张照片`;
    return;
  }
  updateConfig({ wallpapers: [...cur, wid] });
}

function triggerFilePick(): void {
  uploadError.value = '';
  fileInputRef.value?.click();
}

async function onFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const files = input.files ? [...input.files] : [];
  input.value = '';
  if (!files.length) return;

  uploadError.value = '';
  for (const file of files) {
    const preErr = validateWallpaperFile(file);
    if (preErr) {
      uploadError.value = preErr;
      return;
    }
  }

  uploading.value = true;
  try {
    let nextSelected = [...props.screensaver.wallpapers];
    for (const file of files) {
      const created = await kioskStore.uploadWallpaperFile(file);
      if (!nextSelected.includes(created.id) && nextSelected.length < MAX_KIOSK_WALLPAPERS) {
        nextSelected.push(created.id);
      }
    }
    updateConfig({ wallpapers: nextSelected });
  } catch (err) {
    uploadError.value = formatWallpaperUploadError(err);
  } finally {
    uploading.value = false;
  }
}

async function confirmDeleteWallpaper(): Promise<void> {
  const target = confirmingDelete.value;
  if (!target || deletingBusy.value) return;
  deletingBusy.value = true;
  try {
    await kioskStore.removeWallpaper(target.id);
    if (props.screensaver.wallpapers.includes(target.id)) {
      updateConfig({
        wallpapers: props.screensaver.wallpapers.filter((id) => id !== target.id),
      });
    }
    confirmingDelete.value = null;
  } catch (err) {
    uploadError.value = err instanceof Error ? err.message : '删除照片失败';
  } finally {
    deletingBusy.value = false;
  }
}

function handleImgError(wid: string): void {
  if (refreshedOnceFor.has(wid)) return;
  refreshedOnceFor.add(wid);
  void kioskStore.fetchWallpapers(true).catch(() => {});
}

const removing = ref(false);
watch(open, value => { if (value) removing.value = false; });
</script>
<template>
  <Sheet v-model:open="open" title="屏保">
    <template #action>
      <button v-if="screensaver.mode === 'wallpaper' && kioskStore.wallpapers.length" class="detail-round" :aria-pressed="removing" aria-label="删除照片" @click="removing = !removing">
        <MdiIcon :path="removing ? mdiCheck : mdiDeleteOutline"/>
      </button>
    </template>
    <div class="segments">
      <button :aria-pressed="screensaver.mode === 'clock'" @click="updateConfig({mode:'clock'})">时钟</button>
      <button :aria-pressed="screensaver.mode === 'wallpaper'" @click="updateConfig({mode:'wallpaper'})">照片</button>
    </div>
    <div class="list-group">
      <SelectRow label="无人操作" :icon="mdiClockOutline" :value="screensaver.idle_s" @change="updateConfig({idle_s:Number(($event.target as HTMLSelectElement).value)})">
        <option v-for="o in timeOptions([30,60,120,300,600],screensaver.idle_s)" :key="o.value" :value="o.value">{{ o.label }}</option>
      </SelectRow>
      <SelectRow v-if="screensaver.mode === 'wallpaper'" label="换一张" :icon="mdiImageOutline" :value="screensaver.interval_s" @change="updateConfig({interval_s:Number(($event.target as HTMLSelectElement).value)})">
        <option v-for="o in timeOptions([15,30,60,300],screensaver.interval_s)" :key="o.value" :value="o.value">{{ o.label }}</option>
      </SelectRow>
      <label class="list-row"><MdiIcon :path="mdiWeatherNight"/>夜间调暗<Switch class="sdk-switch list-end" :checked="screensaver.night_dim" @checked-change="updateConfig({night_dim:$event})"><SwitchThumb/></Switch></label>
    </div>
    <template v-if="screensaver.mode === 'wallpaper'">
      <p v-if="!screensaver.wallpapers.length">还没选照片，先显示时钟。</p>
      <div class="photos">
        <button v-for="wp in kioskStore.wallpapers" :key="wp.id" :aria-pressed="screensaver.wallpapers.includes(wp.id)" :aria-label="(removing ? '删除照片 ' : '选择照片 ')+wp.name" @click="removing ? confirmingDelete = wp : toggleWallpaperSelected(wp.id)">
          <img :src="wp.url" alt="" @error="handleImgError(wp.id)"/>
          <MdiIcon v-if="removing || screensaver.wallpapers.includes(wp.id)" :class="{ removing }" :path="removing ? mdiDeleteOutline : mdiCheck"/>
        </button>
        <button v-if="!removing" aria-label="上传照片" :disabled="uploading" @click="triggerFilePick"><MdiIcon :path="mdiPlus" :size="32"/></button>
      </div>
      <input hidden ref="fileInputRef" type="file" accept="image/jpeg,image/png,image/webp" multiple @change="onFileSelected"/>
      <p v-if="uploadError" role="alert" class="list-error">{{ uploadError }}</p>
      <ConfirmationDialog v-if="confirmingDelete" title="删除照片？" description="使用这张照片的墙屏也会移除它。" confirm-label="删除" :disabled="deletingBusy" @answer="$event ? confirmDeleteWallpaper() : confirmingDelete = null"/>
    </template>
  </Sheet>
</template>
<style scoped>
.photos { display: grid; grid-template-columns: repeat(3,1fr); gap: 10px; }
.photos button { position: relative; display: grid; place-items: center; border: none; padding: 0; background: var(--glass-chip); border-radius: 18px; overflow: hidden; aspect-ratio: 1.6; }
img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
img + svg { position: absolute; right: 8px; top: 8px; padding: 4px; width: 28px; height: 28px; background: white; color: black; border-radius: 50%; }
img + svg.removing { color: var(--color-accent-ink); background: var(--color-danger); }
</style>
