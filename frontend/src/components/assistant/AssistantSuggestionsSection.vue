<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { mdiCheck, mdiClose, mdiCreation, mdiRefresh } from '@mdi/js';
import type { AssistantAcceptSuggestionResponse, Scene } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useMinBusy } from '@/composables/useMinBusy';
import { useRelativeTime } from '@/composables/useRelativeTime';
import { useAssistantStore } from '@/stores/assistant';
import { useDevicesStore } from '@/stores/devices';
import { useScenesStore } from '@/stores/scenes';
import { formatSuggestionKindLabel, formatSuggestionSummary } from '@/utils/assistant';

const emit = defineEmits<{
  accepted: [res: AssistantAcceptSuggestionResponse];
}>();

const assistantStore = useAssistantStore();
const devicesStore = useDevicesStore();
const scenesStore = useScenesStore();

const refreshBusy = useMinBusy(() => assistantStore.suggestionsRefreshing);
const lastRefresh = computed(() => assistantStore.suggestionsLastRefresh);
const lastRefreshRel = useRelativeTime(() => lastRefresh.value?.at ?? null);

const emptyStateInfo = computed<{
  message: string;
  reasons: string[];
}>(() => {
  const info = lastRefresh.value;
  if (!info) {
    return {
      message: '暂无新推荐，可点击右上角「重新分析」生成自动化建议',
      reasons: [],
    };
  }
  const reasons = Array.isArray(info.reasons) ? info.reasons : [];
  if (reasons.includes('not_enough_data')) {
    return {
      message: '操作记录还不够多，多用几天 hub 控制设备后再试',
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
    message: '暂无新推荐，可点击右上角「重新分析」生成自动化建议',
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

onMounted(() => {
  if (
    assistantStore.enabled &&
    !assistantStore.suggestionsLoaded &&
    !assistantStore.suggestionsLoading
  ) {
    void assistantStore.fetchSuggestions().catch(() => {});
  }
});
</script>

<template>
  <section class="suggestions-box" aria-labelledby="assistant-suggestions-heading">
    <header class="suggestions-head">
      <div>
        <h2 id="assistant-suggestions-heading">
          <MdiIcon :path="mdiCreation" :size="18" class="title-icon" />
          <span>AI 推荐</span>
        </h2>
        <p class="suggestions-sub">
          <span>结合近期习惯自动建议的场景、定时与触发规则</span>
          <span v-if="lastRefreshRel" class="last-refresh-tag tabular-nums">
            · 上次分析：{{ lastRefreshRel }}
          </span>
        </p>
      </div>
      <button
        type="button"
        class="refresh-btn"
        :disabled="refreshBusy || assistantStore.suggestionsLoading"
        :aria-busy="refreshBusy"
        @click="handleRefresh"
      >
        <span class="refresh-icon" :data-busy="refreshBusy">
          <MdiIcon :path="mdiRefresh" :size="16" />
        </span>
        <span>{{ assistantStore.suggestionsRefreshing ? '分析中…' : '重新分析' }}</span>
      </button>
    </header>

    <div
      v-if="assistantStore.suggestionsRefreshing"
      class="state-note"
      role="status"
      aria-live="polite"
    >
      正在分析近期设备操作记录与传感器历史，通常需要 10–30 秒…
    </div>

    <div
      v-if="assistantStore.suggestionsError"
      class="error-box"
      role="alert"
    >
      <span>{{ assistantStore.suggestionsError }}</span>
      <button type="button" class="retry-btn" @click="assistantStore.fetchSuggestions().catch(() => {})">
        重试
      </button>
    </div>

    <div
      v-if="assistantStore.suggestionsLoading && !assistantStore.suggestions.length"
      class="empty-note"
    >
      正在加载 AI 推荐…
    </div>

    <div v-else-if="!assistantStore.suggestions.length" class="empty-block">
      <p class="empty-note">{{ emptyStateInfo.message }}</p>
      <details v-if="emptyStateInfo.reasons.length" class="dropped-reasons">
        <summary class="dropped-summary tabular-nums">
          查看原因（{{ emptyStateInfo.reasons.length }}）
        </summary>
        <ul class="dropped-list">
          <li v-for="(reason, idx) in emptyStateInfo.reasons" :key="idx">
            {{ reason }}
          </li>
        </ul>
      </details>
    </div>

    <div v-else class="suggestion-list">
      <article
        v-for="item in assistantStore.suggestions"
        :key="item.id"
        class="suggestion-card"
        :data-suggestion-id="item.id"
      >
        <div class="suggestion-top">
          <span class="kind-pill" :data-kind="item.kind">
            {{ formatSuggestionKindLabel(item.kind) }}
          </span>
          <h3>{{ item.title }}</h3>
        </div>

        <p class="suggestion-reason">{{ item.reason }}</p>

        <p class="suggestion-summary">
          {{ formatSuggestionSummary(item, devicesStore.byAlias, scenesById) }}
        </p>

        <div class="suggestion-actions">
          <button
            type="button"
            class="accept-btn"
            :disabled="Boolean(assistantStore.suggestionBusy[item.id])"
            @click="handleAccept(item.id)"
          >
            <MdiIcon :path="mdiCheck" :size="16" />
            <span>{{ assistantStore.suggestionBusy[item.id] ? '创建中…' : '采用' }}</span>
          </button>
          <button
            type="button"
            class="dismiss-btn"
            :disabled="Boolean(assistantStore.suggestionBusy[item.id])"
            @click="handleDismiss(item.id)"
          >
            <MdiIcon :path="mdiClose" :size="16" />
            <span>忽略</span>
          </button>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.suggestions-box {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}

.suggestions-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.suggestions-head h2 {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-base);
  font-weight: 600;
}

.title-icon {
  color: var(--color-accent-text);
}

.suggestions-sub {
  margin-top: 2px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.refresh-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
}

.refresh-btn > span:last-child {
  text-box: trim-both cap alphabetic;
}

.refresh-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.state-note {
  padding: var(--space-3);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
  font-size: var(--text-xs);
  font-weight: 500;
}

.error-box {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-3);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-danger);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--text-xs);
  font-weight: 600;
}

.retry-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 var(--space-3);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.empty-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.empty-note {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.last-refresh-tag {
  margin-left: 4px;
  color: var(--color-ink-subtle);
}

.dropped-reasons {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dropped-summary {
  cursor: pointer;
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--color-ink-muted);
}

.dropped-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-ink-muted);
  overflow-wrap: anywhere;
}

.suggestion-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.suggestion-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
}

.suggestion-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.suggestion-top h3 {
  font-size: var(--text-sm);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.kind-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 8px;
  border-radius: var(--radius-pill);
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.suggestion-reason {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  overflow-wrap: anywhere;
}

.suggestion-summary {
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-xs);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  font-size: var(--text-xs);
  color: var(--color-ink);
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.suggestion-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-1);
}

.accept-btn,
.dismiss-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
}

.accept-btn > span,
.dismiss-btn > span {
  text-box: trim-both cap alphabetic;
}

.accept-btn {
  border: none;
  background: var(--color-accent);
  color: var(--color-accent-ink);
}

.accept-btn:hover:not(:disabled) {
  background: var(--color-accent-hover);
}

.dismiss-btn {
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
}

.accept-btn:disabled,
.dismiss-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
