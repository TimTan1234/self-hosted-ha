<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import ConfirmationDialog from '@/components/ConfirmationDialog.vue';
import { useConnectionStore } from '@/stores/connection';

const props = defineProps<{
  kind: '定时' | '自动化' | '场景自动执行';
  name: string;
  checked: boolean;
  disabled?: boolean;
  hasEnd?: boolean;
}>();
const emit = defineEmits<{ change: [enabled: boolean] }>();
const connection = useConnectionStore();
const reviewing = ref(false);
const blocked = computed(() => props.disabled || connection.awaitingSnapshot || connection.usingCachedSnapshot);
const impact = computed(() => {
  if (props.kind === '场景自动执行') return '手动执行和每周定时不受影响。';
  return '全家的手机和墙屏都会停用。' + (props.hasEnd ? '已经打开的设备不会自动关。' : '');
});
watch(() => [props.checked, props.name, props.hasEnd, blocked.value], () => { reviewing.value = false; });
function request(enabled: boolean) {
  if (blocked.value || props.checked === enabled) return;
  if (enabled) emit('change', true);
  else reviewing.value = true;
}
function answer(approved: boolean) {
  if (reviewing.value && approved && !blocked.value && props.checked) emit('change', false);
  reviewing.value = false;
}
</script>

<template>
  <Switch
    :checked="checked"
    :disabled="blocked"
    :aria-label="`${kind} ${name}`"
    class="sdk-switch"
    @checked-change="request"
  >
    <SwitchThumb class="sdk-switch-thumb" />
  </Switch>
  <ConfirmationDialog v-if="reviewing" :title="`暂停“${name}”${kind === '场景自动执行' ? '的自动执行' : ''}？`"
    :description="impact" confirm-label="确认暂停" @answer="answer" />
</template>
