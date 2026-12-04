<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  mdiCheck,
  mdiClockOutline,
  mdiClose,
  mdiDeleteOutline,
  mdiImageMultipleOutline,
  mdiUpload,
} from '@mdi/js';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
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
      uploadError.value = err instanceof Error ? err.message : '加载壁纸列表失败';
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
    uploadError.value = `每个房间最多选择 ${MAX_KIOSK_WALLPAPERS} 张壁纸`;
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
      uploadError.value = `${file.name}：${preErr}`;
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
    uploadError.value = err instanceof Error ? err.message : '删除壁纸失败';
  } finally {
    deletingBusy.value = false;
  }
}

function handleImgError(wid: string): void {
  if (refreshedOnceFor.has(wid)) return;
  refreshedOnceFor.add(wid);
  void kioskStore.fetchWallpapers(true).catch(() => {});
}

function formatBytes(size: number): string {
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(size / 1024))} KB`;
}

const IDLE_PRESETS = [
  { label: '30 秒', value: 30 },
  { label: '1 分钟', value: 60 },
  { label: '2 分钟', value: 120 },
  { label: '5 分钟', value: 300 },
  { label: '10 分钟', value: 600 },
];

const INTERVAL_PRESETS = [
  { label: '15 秒', value: 15 },
  { label: '30 秒', value: 30 },
  { label: '1 分钟', value: 60 },
  { label: '5 分钟', value: 300 },
];

const selectedCount = computed(() => props.screensaver.wallpapers.length);
</script>

<template>
  <Dialog v-model:open="open" presentation="auto">
    <DialogBackdrop class="saver-backdrop" />
    <DialogContent class="saver-sheet" aria-labelledby="kiosk-saver-title">
      <header class="sheet-head">
        <div>
          <DialogTitle id="kiosk-saver-title" class="sheet-title">屏保与壁纸设置</DialogTitle>
          <DialogDescription class="sheet-desc">
            设置壁挂终端空闲后的屏保模式与本房间轮播壁纸
          </DialogDescription>
        </div>
        <DialogClose class="sheet-close" aria-label="关闭屏保设置">
          <MdiIcon :path="mdiClose" :size="22" />
        </DialogClose>
      </header>

      <div class="sheet-body">
        <section class="setting-card">
          <div class="setting-row">
            <span class="setting-label">屏保模式</span>
            <div class="mode-group" role="group" aria-label="屏保模式">
              <button
                type="button"
                class="seg-btn"
                :aria-pressed="screensaver.mode === 'clock'"
                @click="updateConfig({ mode: 'clock' })"
              >
                <MdiIcon :path="mdiClockOutline" :size="18" />
                <span>防烧屏时钟</span>
              </button>
              <button
                type="button"
                class="seg-btn"
                :aria-pressed="screensaver.mode === 'wallpaper'"
                @click="updateConfig({ mode: 'wallpaper' })"
              >
                <MdiIcon :path="mdiImageMultipleOutline" :size="18" />
                <span>壁纸轮播</span>
              </button>
            </div>
          </div>

          <div class="setting-col">
            <div class="setting-head-inline">
              <label for="kiosk-idle-input" class="setting-label">进入屏保等待（秒）</label>
              <input
                id="kiosk-idle-input"
                type="number"
                min="30"
                max="3600"
                step="10"
                class="num-input tabular-nums"
                :value="screensaver.idle_s"
                @input="
                  updateConfig({
                    idle_s: Math.max(30, Math.min(3600, Number(($event.target as HTMLInputElement).value) || 30)),
                  })
                "
              />
            </div>
            <div class="preset-row">
              <button
                v-for="p in IDLE_PRESETS"
                :key="p.value"
                type="button"
                class="preset-pill"
                :aria-pressed="screensaver.idle_s === p.value"
                @click="updateConfig({ idle_s: p.value })"
              >
                {{ p.label }}
              </button>
            </div>
          </div>

          <div v-if="screensaver.mode === 'wallpaper'" class="setting-col">
            <div class="setting-head-inline">
              <label for="kiosk-interval-input" class="setting-label">壁纸切换间隔（秒）</label>
              <input
                id="kiosk-interval-input"
                type="number"
                min="10"
                max="3600"
                step="5"
                class="num-input tabular-nums"
                :value="screensaver.interval_s"
                @input="
                  updateConfig({
                    interval_s: Math.max(10, Math.min(3600, Number(($event.target as HTMLInputElement).value) || 60)),
                  })
                "
              />
            </div>
            <div class="preset-row">
              <button
                v-for="p in INTERVAL_PRESETS"
                :key="p.value"
                type="button"
                class="preset-pill"
                :aria-pressed="screensaver.interval_s === p.value"
                @click="updateConfig({ interval_s: p.value })"
              >
                {{ p.label }}
              </button>
            </div>
          </div>

          <label class="switch-row">
            <span class="switch-copy">
              <strong>夜间自动调暗（22:00 – 07:00）</strong>
              <small>夜间改用暖色低亮度时钟，不显示壁纸照片以免刺眼</small>
            </span>
            <Switch
              :checked="screensaver.night_dim"
              aria-label="夜间自动调暗"
              class="sdk-switch"
              @checked-change="updateConfig({ night_dim: $event })"
            >
              <SwitchThumb class="sdk-switch-thumb" />
            </Switch>
          </label>
        </section>

        <section class="library-card">
          <div class="library-head">
            <div>
              <h3>壁纸库（已选 {{ selectedCount }} / {{ MAX_KIOSK_WALLPAPERS }}）</h3>
              <p>支持 JPG / PNG / WebP，单张不超过 10 MB，跨所有房间共享</p>
            </div>
            <input
              ref="fileInputRef"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              class="sr-only"
              aria-label="选择壁纸图片文件"
              @change="onFileSelected"
            />
            <button
              type="button"
              class="upload-btn"
              :disabled="uploading"
              @click="triggerFilePick"
            >
              <MdiIcon :path="mdiUpload" :size="18" />
              <span>{{ uploading ? '上传中…' : '上传壁纸' }}</span>
            </button>
          </div>

          <p v-if="uploadError" class="upload-error" role="alert">{{ uploadError }}</p>
          <p
            v-if="screensaver.mode === 'wallpaper' && selectedCount === 0"
            class="warn-note"
          >
            当前未勾选壁纸，空闲时将先展示时钟屏保，请在下方勾选至少 1 张壁纸。
          </p>

          <p v-if="kioskStore.wallpapersLoading && !kioskStore.wallpapers.length" class="empty-msg">
            正在加载壁纸库…
          </p>
          <p v-else-if="!kioskStore.wallpapers.length" class="empty-msg">
            壁纸库暂无图片，请点击右上角上传本地照片
          </p>

          <div v-else class="wallpaper-grid">
            <article
              v-for="wp in kioskStore.wallpapers"
              :key="wp.id"
              class="wp-card"
              :data-selected="screensaver.wallpapers.includes(wp.id) || undefined"
            >
              <button
                type="button"
                class="wp-select-btn"
                :aria-pressed="screensaver.wallpapers.includes(wp.id)"
                :aria-label="`选择壁纸 ${wp.name}`"
                @click="toggleWallpaperSelected(wp.id)"
              >
                <img
                  :src="wp.url"
                  :alt="wp.name"
                  class="wp-thumb"
                  loading="lazy"
                  @error="handleImgError(wp.id)"
                />
                <span class="wp-check" aria-hidden="true">
                  <MdiIcon
                    v-if="screensaver.wallpapers.includes(wp.id)"
                    :path="mdiCheck"
                    :size="18"
                  />
                </span>
              </button>

              <div class="wp-meta">
                <div class="wp-text">
                  <strong class="wp-name">{{ wp.name }}</strong>
                  <small class="wp-spec tabular-nums">
                    {{ wp.width && wp.height ? `${wp.width}×${wp.height} · ` : '' }}{{ formatBytes(wp.size) }}
                  </small>
                </div>
                <button
                  type="button"
                  class="wp-del-btn"
                  :aria-label="`删除壁纸 ${wp.name}`"
                  @click="confirmingDelete = wp"
                >
                  <MdiIcon :path="mdiDeleteOutline" :size="18" />
                </button>
              </div>
            </article>
          </div>
        </section>
      </div>

      <footer class="sheet-foot">
        <button type="button" class="done-btn" @click="open = false">完成设置</button>
      </footer>
    </DialogContent>
  </Dialog>

  <Dialog
    v-if="confirmingDelete"
    :open="Boolean(confirmingDelete)"
    presentation="auto"
    @update:open="(v) => !v && (confirmingDelete = null)"
  >
    <DialogBackdrop class="confirm-backdrop" />
    <DialogContent class="confirm-dialog" aria-labelledby="delete-wp-title">
      <DialogTitle id="delete-wp-title" class="confirm-title">
        删除壁纸「{{ confirmingDelete.name }}」？
      </DialogTitle>
      <DialogDescription class="confirm-desc">
        删除壁纸会将其从所有房间的壁挂终端布局中一并移除，且无法恢复。
      </DialogDescription>
      <div class="confirm-actions">
        <button
          type="button"
          class="ghost-btn"
          :disabled="deletingBusy"
          @click="confirmingDelete = null"
        >
          取消
        </button>
        <button
          type="button"
          class="danger-btn"
          :disabled="deletingBusy"
          @click="confirmDeleteWallpaper"
        >
          {{ deletingBusy ? '删除中…' : '确认删除' }}
        </button>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.saver-backdrop,
.confirm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 62;
  background: var(--color-overlay);
}

.saver-sheet {
  position: fixed;
  z-index: 63;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(760px, calc(100vw - 32px));
  max-height: 86dvh;
  display: flex;
  flex-direction: column;
  padding: 24px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border);
  background: var(--color-surface-elevated);
  color: var(--color-ink);
  box-shadow: var(--shadow-sheet);
}

.sheet-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}

.sheet-title {
  font-size: var(--text-lg);
  font-weight: 600;
}

.sheet-desc {
  margin-top: 4px;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
}

.sheet-close {
  display: grid;
  place-items: center;
  min-width: 52px;
  min-height: 52px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  flex-shrink: 0;
}

.sheet-body {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding-right: 4px;
}

.setting-card,
.library-card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}

.setting-row,
.setting-head-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.setting-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.setting-label {
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.mode-group {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.seg-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 52px;
  padding: 0 18px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
}

.seg-btn > span {
  text-box: trim-both cap alphabetic;
}

.seg-btn[aria-pressed='true'] {
  background: var(--color-accent-soft);
  border-color: var(--color-accent);
  color: var(--color-accent-text);
  font-weight: 600;
}

.num-input {
  width: 112px;
  min-height: 52px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-base);
  line-height: 1.25;
}

.preset-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.preset-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0 14px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-xs);
  font-weight: 500;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.preset-pill[aria-pressed='true'] {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-accent-ink);
  font-weight: 600;
}

.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  min-height: 52px;
  cursor: pointer;
}

.switch-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.switch-copy strong {
  font-size: var(--text-sm);
  font-weight: 600;
}

.switch-copy small {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

:deep([data-slot='switch']) {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 52px;
  height: 30px;
  padding: 3px;
  flex-shrink: 0;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
}

:deep([data-slot='switch'][data-checked]) {
  background: var(--color-accent);
  border-color: var(--color-accent);
}

:deep([data-slot='switch-thumb']) {
  display: block;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--color-ink);
  transition: transform var(--duration-fast) var(--ease-out);
}

:deep([data-slot='switch'][data-checked] [data-slot='switch-thumb']) {
  transform: translateX(22px);
  background: var(--color-accent-ink);
}

.library-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.library-head h3 {
  font-size: var(--text-base);
  font-weight: 600;
}

.library-head p {
  margin-top: 2px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.upload-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 52px;
  padding: 0 18px;
  border: none;
  border-radius: var(--radius-pill);
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
}

.upload-btn > span {
  text-box: trim-both cap alphabetic;
}

.upload-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.upload-error {
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-danger);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--text-xs);
  font-weight: 600;
}

.warn-note {
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--color-warn-soft);
  color: var(--color-warn);
  font-size: var(--text-xs);
}

.empty-msg {
  padding: 16px 0;
  text-align: center;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
}

.wallpaper-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 12px;
}

.wp-card {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-md);
  border: 2px solid var(--color-border);
  background: var(--color-bg-subtle);
  overflow: hidden;
}

.wp-card[data-selected] {
  border-color: var(--color-accent);
}

.wp-select-btn {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 10;
  padding: 0;
  border: none;
  background: var(--raw-dark-bg);
  overflow: hidden;
}

.wp-thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.wp-check {
  position: absolute;
  top: 10px;
  right: 10px;
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.85);
  background: rgba(15, 13, 11, 0.55);
  color: var(--color-accent-ink);
}

.wp-card[data-selected] .wp-check {
  background: var(--color-accent);
  border-color: var(--color-accent);
}

.wp-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
}

.wp-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.wp-name {
  font-size: var(--text-xs);
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wp-spec {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.wp-del-btn {
  display: grid;
  place-items: center;
  min-width: 44px;
  min-height: 44px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-ink-muted);
  flex-shrink: 0;
}

.wp-del-btn:hover {
  border-color: var(--color-danger);
  color: var(--color-danger);
}

.sheet-foot {
  margin-top: 16px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
}

.done-btn,
.ghost-btn,
.danger-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 52px;
  padding: 0 22px;
  border-radius: var(--radius-pill);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.done-btn {
  border: none;
  background: var(--color-accent);
  color: var(--color-accent-ink);
}

.confirm-dialog {
  position: fixed;
  z-index: 65;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(440px, calc(100vw - 24px));
  padding: 22px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border);
  background: var(--color-surface-elevated);
  color: var(--color-ink);
  box-shadow: var(--shadow-sheet);
}

.confirm-title {
  font-size: var(--text-lg);
  font-weight: 600;
}

.confirm-desc {
  margin-top: 8px;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  line-height: 1.5;
}

.confirm-actions {
  margin-top: 20px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}

.ghost-btn {
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
}

.danger-btn {
  border: none;
  background: var(--color-danger);
  color: var(--color-accent-ink);
}
</style>
