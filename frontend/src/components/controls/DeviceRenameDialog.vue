<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Sheet from '@/components/Sheet.vue';
import type { Device } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { validateDeviceName } from '@/utils/actionSchema';

const props = defineProps<{
  device: Device;
  trigger?: HTMLElement;
}>();

defineEmits<{ closed: [] }>();
const open = defineModel<boolean>('open', { default: false });

const devicesStore = useDevicesStore();

const draftName = ref('');
const errorMsg = ref('');
const saving = ref(false);

watch(
  [open, () => props.device.alias],
  ([isOpen]) => {
    if (isOpen) {
      draftName.value = props.device.name;
      errorMsg.value = '';
    }
  },
  { immediate: true },
);

const trimmedLength = computed(() => draftName.value.trim().length);
const defaultLabel = computed(() => props.device.default_name || props.device.alias);

function handleInput(): void {
  if (errorMsg.value) {
    errorMsg.value = '';
  }
}

async function submitRename(): Promise<void> {
  if (saving.value || !trimmedLength.value) return;
  const validationError = validateDeviceName(draftName.value);
  if (validationError) {
    errorMsg.value = validationError;
    return;
  }

  saving.value = true;
  errorMsg.value = '';
  try {
    await devicesStore.renameDevice(props.device.alias, draftName.value.trim());
    open.value = false;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '修改设备名称失败';
  } finally {
    saving.value = false;
  }
}

async function restoreDefault(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  errorMsg.value = '';
  try {
    await devicesStore.renameDevice(props.device.alias, null);
    open.value = false;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '恢复默认名称失败';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Sheet :trigger="trigger" v-model:open="open" @closed="$emit('closed')" title="编辑设备名称" focus-input>
    <form class="rename-form" @submit.prevent="submitRename">
      <input class="field" id="device-rename-input" v-model="draftName" aria-label="显示名称" autocomplete="off"
        :disabled="saving" :aria-invalid="!!errorMsg || trimmedLength > 64"
        :aria-describedby="errorMsg || trimmedLength > 64 ? 'device-rename-error' : undefined" @input="handleInput" />
      <p v-if="errorMsg || trimmedLength > 64" id="device-rename-error" class="list-error" role="alert">
        {{ errorMsg || validateDeviceName(draftName) }}
      </p>
      <button class="save-btn" type="submit" :disabled="saving || !trimmedLength || trimmedLength > 64">
        {{ saving ? '保存中…' : '保存' }}
      </button>
      <button v-if="device.name_overridden" type="button" class="restore-btn" :disabled="saving" @click="restoreDefault">
        恢复默认<span class="sr-only">（{{ defaultLabel }}）</span>
      </button>
    </form>
  </Sheet>
</template>

<style scoped>
.rename-form { display: grid; gap: 12px; padding: 6px 2px 0; }
button { border: none; min-height: 52px; border-radius: 28px; background: none; }
.save-btn { color: var(--color-accent-ink); background: var(--color-ink); }
.save-btn:disabled { opacity: .5; }
</style>
