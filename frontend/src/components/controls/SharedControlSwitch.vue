<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import ConfirmationDialog from '@/components/ConfirmationDialog.vue';
import { useConnectionStore } from '@/stores/connection';

const props = defineProps<{
  kind: '定时' | '自动化' | '场景自动触发';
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
  if (props.kind === '场景自动触发') return '家人的所有终端都会暂停这个场景的自动触发。手动执行和已有的每周定时仍然有效。';
  if (props.hasEnd) return '全家的开始和结束动作都会暂停。已开启的设备不会自动关闭，请检查是否需要手动关闭。';
  return '全家共用这项任务。暂停后将停止后续自动执行，已发出的指令和设备当前状态不会改变。';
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
  <ConfirmationDialog v-if="reviewing" :title="`暂停${kind}「${name}」？`"
    :description="impact" confirm-label="确认暂停" @answer="answer" />
</template>
