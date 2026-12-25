<script setup lang="ts">
import { computed, ref } from 'vue';
import { mdiChevronRight, mdiClose } from '@mdi/js';
import type { AssistantAcceptSuggestionResponse, Scene } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useAssistantStore } from '@/stores/assistant';
import { useDevicesStore } from '@/stores/devices';
import { useScenesStore } from '@/stores/scenes';
import { formatSuggestionSummary } from '@/utils/assistant';

const emit = defineEmits<{
  accepted: [res: AssistantAcceptSuggestionResponse];
}>();

const assistantStore = useAssistantStore();
const devicesStore = useDevicesStore();
const scenesStore = useScenesStore();

const analyzed = ref(false);
const lastRefresh = computed(() => assistantStore.suggestionsLastRefresh);


const emptyStateInfo = computed<{
  message: string;
  reasons: string[];
}>(() => {
  const info = lastRefresh.value;
  if (!info) {
    return {
      message: '暂未发现可自动化的规律',
      reasons: [],
    };
  }
  const reasons = Array.isArray(info.reasons) ? info.reasons : [];
  if (reasons.includes('not_enough_data')) {
    return {
      message: '操作记录还不够多，多用几天后再试',
      reasons: [],
    };
  }
  if (info.returned > 0 && info.valid === 0) {
    return {
      message: `AI 给出了 ${info.returned} 条建议，但都无法使用`,
      reasons,
    };
  }
  if (info.returned === 0) {
    return {
      message: '分析完成，暂未发现可自动化的规律',
      reasons: [],
    };
  }
  return {
    message: '暂未发现可自动化的规律',
    reasons: [],
  };
});

const scenesById = computed<Record<string, Scene>>(() => {
  const out: Record<string, Scene> = {};
  for (const sc of scenesStore.scenes) {
    out[sc.id] = sc;
  }
  return out;
});

function handleRefresh(): void {
  analyzed.value = true;
  void assistantStore.refreshSuggestions().catch(() => {});
}

async function handleAccept(id: string): Promise<void> {
  const res = await assistantStore.acceptSuggestion(id);
  if (res) {
    emit('accepted', res);
  }
}

function handleDismiss(id: string): void {
  void assistantStore.dismissSuggestion(id);
}

defineExpose({ analyze: handleRefresh });
</script>

<template>
  <p v-if="assistantStore.suggestionsRefreshing" role="status">正在分析最近的操作，约半分钟</p>
  <div v-else-if="analyzed && !assistantStore.suggestions.length && !assistantStore.suggestionsError" role="status" class="list-row">
    <div>{{ emptyStateInfo.message }}
      <details v-if="emptyStateInfo.reasons.length" class="dropped-reasons">
        <summary class="list-row">查看原因<span class="list-end"><MdiIcon :path="mdiChevronRight"/></span></summary>
        <p v-for="(reason, index) in emptyStateInfo.reasons" :key="index">{{ reason }}</p>
      </details>
    </div>
    <button class="detail-round list-end" aria-label="关闭分析结果" @click="analyzed = false"><MdiIcon :path="mdiClose" /></button>
  </div>
  <article v-for="item in assistantStore.suggestions" :key="item.id" class="suggestion-card page-group" :data-suggestion-id="item.id">
    <h3>{{ item.title }}</h3>
    <p>{{ item.reason }}</p>
    <span class="sr-only">{{ formatSuggestionSummary(item, devicesStore.byAlias, scenesById) }}</span>
    <footer>
      <button class="dismiss-btn" :disabled="!!assistantStore.suggestionBusy[item.id]" @click="handleDismiss(item.id)">忽略</button>
      <button class="page-action" :disabled="!!assistantStore.suggestionBusy[item.id]" @click="handleAccept(item.id)">采用</button>
    </footer>
  </article>
</template>

<style scoped>
article { padding-block: 16px; margin-top: 16px; overflow-wrap: anywhere; }
h3 { font-size: 17px; font-weight: 500; }
p { font-size: 15px; margin-top: 6px; color: var(--color-ink-muted); }
footer { display: flex; justify-content: flex-end; gap: 12px; margin-top: 10px; }
.dismiss-btn { border: none; background: none; min-width: 60px; }
</style>
