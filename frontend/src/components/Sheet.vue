<script lang="ts">
const sheets = ref<symbol[]>([]);
</script>

<script setup lang="ts">
import { watch, computed, onUnmounted, ref } from 'vue';
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle } from '@ui-sdk/vue/drawer';
import { mdiArrowLeft, mdiClose } from '@mdi/js';
import MdiIcon from './MdiIcon.vue';
import { useUiStore } from '@/stores/ui';

const props = defineProps<{ title: string; back?: boolean; hideClose?: boolean; chat?: boolean; recording?: boolean; device?: boolean; trigger?: HTMLElement; focusInput?: boolean }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ back: []; closed: []; cancelRecording: [] }>();
const ui = useUiStore();
const media = window.matchMedia?.('(min-width: 960px)');
const wide = ref(media?.matches);
function resize() { wide.value = media.matches; }
media?.addEventListener('change', resize);
onUnmounted(() => media?.removeEventListener('change', resize));
const right = computed(() => props.device || ui.kioskMode || wide.value);
const id = Symbol();
const index = computed(() => sheets.value.indexOf(id));
const stacked = ref(false);
watch(open, (value, _, cleanup) => {
  if (!value) return;
  stacked.value = sheets.value.length > 0;
  sheets.value.push(id);
  cleanup(() => sheets.value.splice(sheets.value.indexOf(id), 1));
}, { immediate: true });
</script>

<template>
  <Drawer v-model:open="open" :side="right ? 'right' : 'bottom'" driver="pointer"
    :dismissible="!recording" @dismiss-attempt="details => { if (details.reason === 'escape-key') emit('cancelRecording') }"
    :physics="{ response: .32, dampingRatio: 1 }" @open-change-complete="value => { if (!value) emit('closed') }">
    <DrawerBackdrop class="sheet-backdrop" :class="{ stacked }" />
    <DrawerContent class="sheet glass-float" :class="{ covered: index >= 0 && index < sheets.length - 1, 'device-drawer': device, 'chat-sheet': chat }"
      :initial-focus="focusInput ? 'input' : 'content'" :final-focus="trigger">
      <template v-if="device">
        <DrawerTitle class="sr-only">{{ title }}</DrawerTitle>
        <slot :stacked="stacked" />
      </template>
      <template v-else>
        <DrawerClose v-if="!right && !hideClose" class="sheet-grip" :aria-label="chat ? '关闭对话' : '关闭'" />
        <header class="sheet-head">
          <button v-if="back" type="button" class="detail-round" aria-label="返回" @click="emit('back')"><MdiIcon :path="mdiArrowLeft" /></button>
          <DrawerClose v-else-if="right && !hideClose" class="detail-round" :aria-label="stacked ? '返回' : chat ? '关闭对话' : '关闭'"><MdiIcon :path="stacked ? mdiArrowLeft : mdiClose" :size="24" /></DrawerClose>
          <DrawerTitle :class="{ long: title.length > 20 }">{{ title }}</DrawerTitle>
          <slot name="action" />
        </header>
        <div class="sheet-body"><slot :stacked="stacked" /></div>
        <footer v-if="$slots.footer" class="sheet-footer"><slot name="footer" /></footer>
      </template>
    </DrawerContent>
  </Drawer>
</template>

<style>
.sheet-backdrop {
  position: fixed; inset: 0; width: auto; height: auto; margin: 0; padding: 0; border: 0;
  background: var(--color-overlay);
}
.sheet-backdrop[data-hidden] { display: none; }
.sheet {
  --gap-bottom: max(8px, env(safe-area-inset-bottom));
  position: relative; display: flex; flex-direction: column; overflow: hidden; color: var(--color-ink); outline: none;
  height: fit-content; width: calc(100% - 16px); margin: 0 8px var(--gap-bottom); padding: 0 20px 20px;
  max-height: calc(var(--visual-viewport-height, 100dvh) - 60px - var(--gap-bottom));
  border-radius: var(--radius-sheet);
  box-shadow: var(--liquid-shadow), var(--shadow-sheet);
}
.sheet[data-side="right"] {
  width: min(480px, 100% - 32px); height: calc(100% - 32px); max-height: none;
  margin: 16px; padding: 20px 24px;
}
.sheet {
  transition:
    opacity var(--duration-base) var(--ease-out),
    scale var(--duration-spring) var(--ease-out),
    transform var(--duration-spring) var(--ease-out);
}
.sheet.covered { opacity: 0; }
@media (prefers-reduced-motion: no-preference) {
  .sheet.covered {
    scale: .95;
    transform: translateY(-10px);
  }
  .sheet[data-side="right"].covered {
    transform: translateX(-14px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .sheet { transition: opacity 120ms ease-out; }
}
.sheet:not(.chat-sheet) > .sheet-body {
  padding-bottom: 20px; margin-bottom: -20px;
  -webkit-mask-image: linear-gradient(black calc(100% - 20px), transparent);
  mask-image: linear-gradient(black calc(100% - 20px), transparent);
}
.sheet.device-drawer { display: block; overflow-y: auto; overscroll-behavior: contain; padding: 0; }
.sheet-grip { flex: none; height: 44px; margin-bottom: -15px; align-self: center; width: 96px; position: relative; background: none; padding: 12px 0 27px; border: 0; }
.sheet-grip::before { content: ''; display: block; width: 40px; height: 5px; margin: auto; border-radius: var(--radius-pill); background: var(--color-ink-muted); opacity: .45; }
.sheet-head { flex: none; display: flex; align-items: center; gap: 12px; min-height: 48px; margin-bottom: 6px; }
.sheet-head .detail-round { flex: none; }
.sheet-head h2.long { font-size: 22px; -webkit-line-clamp: 4; }
.sheet-head h2 { padding-bottom: 3px; margin-bottom: -3px; flex: 1; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; font-size: 28px; font-weight: 600; letter-spacing: -0.02em; line-height: 1.25; }
.sheet .detail-round { border: 1px solid var(--glass-ring); background: var(--glass-chip); box-shadow: inset 0 1px 0 var(--glass-hi); }
.sheet-body { overflow-y: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 16px; }
.sheet-body:has(.tile-grid, .fav) { margin-inline: -12px; padding-inline: 12px; }
.sheet-body > * { flex-shrink: 0; }
.sheet-footer { padding-top: 16px; }
.sheet-footer > button { width: 100%; height: 56px; border: 0; border-radius: var(--radius-pill); background: var(--color-ink); color: var(--color-accent-ink); font-weight: 600; box-shadow: var(--shadow-tile); }
.sheet-backdrop.stacked { background: none; }
html:has(.sheet-backdrop[data-open]) {
  /* 根背景需要不透明色，兼容浏览器无法从透明遮罩提取色道。 */
  background-color: color-mix(in srgb, var(--dark, #000 52%) var(--light, #141a24 40%), var(--color-bg));
}
@media (prefers-reduced-motion: reduce) {
  .sheet { translate: none !important; }
}
</style>
