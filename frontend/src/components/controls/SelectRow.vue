<script setup lang="ts">
import { onMounted, onUpdated, ref } from 'vue';
import { mdiUnfoldMoreHorizontal } from '@mdi/js';
import MdiIcon from '@/components/MdiIcon.vue';

defineOptions({ inheritAttrs: false });
defineProps<{ label: string; icon?: string }>();
const select = ref<HTMLSelectElement>();
const text = ref('');
function sync() { text.value = select.value?.selectedOptions[0]?.label ?? ''; }
onMounted(sync);
onUpdated(sync);
</script>

<template>
  <label class="list-row">
    <MdiIcon v-if="icon" :path="icon" />{{ label }}
    <span class="list-end" aria-hidden="true"><span>{{ text }}</span><MdiIcon :path="mdiUnfoldMoreHorizontal" :size="18" /></span>
    <select ref="select" :aria-label="label" v-bind="$attrs"><slot /></select>
  </label>
</template>

<style scoped>
select { position: absolute; inset: 0; opacity: 0; width: 100%; height: 100%; font-size: 16px; cursor: pointer; }
label:has(select:focus-visible)::after {
  content: ''; position: absolute; inset: 0 -10px; pointer-events: none;
  outline: 2px solid var(--color-accent-text); border-radius: 14px; outline-offset: -2px;
}
.list-end { max-width: 60%; }
</style>
