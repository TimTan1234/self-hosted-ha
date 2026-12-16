<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Button } from '@ui-sdk/vue/button';
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/vue/segmented-control';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import { clearToken } from '@/api/auth';
import {
  ApiHttpError,
  getAdminMetrics,
  getDeviceTokens,
  getHealth,
} from '@/api/http';
import { stopSession } from '@/api/session';
import type { AdminMetrics, DeviceTokenInfo, HealthResponse } from '@/api/types';
import ConnectionPill from '@/components/ConnectionPill.vue';
import { mdiMonitorDashboard, mdiAccessPoint, mdiRefresh } from '@mdi/js';
import MdiIcon from '@/components/MdiIcon.vue';
import { useMinBusy } from '@/composables/useMinBusy';
import { formatRelativeTime } from '@/composables/useRelativeTime';
import { useAssistantStore } from '@/stores/assistant';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useDiscoveryStore } from '@/stores/discovery';
import { useRoomsStore } from '@/stores/rooms';
import { type ThemePreference, useUiStore } from '@/stores/ui';

const DevicePairingSection = defineAsyncComponent(
  () => import('@/components/settings/DevicePairingSection.vue'),
);

const router = useRouter();
const ui = useUiStore();
const assistantStore = useAssistantStore();
const connection = useConnectionStore();
const devicesStore = useDevicesStore();
const discoveryStore = useDiscoveryStore();
const roomsStore = useRoomsStore();

const mediaPlayers = computed(() =>
  Object.values(devicesStore.byAlias).filter((d) => d.type === 'media_player'),
);

const health = ref<HealthResponse | null>(null);
const healthError = ref('');
const healthLoading = ref(false);
const healthBusy = useMinBusy(healthLoading);
const logoutDialogOpen = ref(false);
const selectedRoom = ref(roomsStore.rooms[0]?.id ?? '');

const isAdmin = ref(false);
const adminTokens = ref<DeviceTokenInfo[]>([]);
const adminMetrics = ref<AdminMetrics | null>(null);
const consoleUrlDraft = ref(ui.chargerConsoleUrl);
const consoleUrlError = ref('');
const terminalIdDraft = ref(assistantStore.terminalId);

watch(
  () => roomsStore.rooms,
  (rooms) => {
    if (!selectedRoom.value && rooms.length > 0) {
      selectedRoom.value = rooms[0]!.id;
    }
  },
);

const kioskPath = computed(() => {
  const roomId = selectedRoom.value || roomsStore.rooms[0]?.id || '';
  return roomId ? `/?kiosk=1&room=${encodeURIComponent(roomId)}` : '/?kiosk=1';
});

const kioskUrl = computed(() => {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}${kioskPath.value}`;
});

const failureRate = computed(() => {
  if (!health.value || health.value.calls_total === 0) return '0%';
  return `${((health.value.calls_failed / health.value.calls_total) * 100).toFixed(1)}%`;
});

const uptimeText = computed(() => {
  if (!health.value) return '--';
  const total = Math.floor(health.value.uptime_s);
  if (total < 60) return `${total} 秒`;
  const mins = Math.floor(total / 60);
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours} 小时 ${remMins} 分`;
});

async function refreshHealth(): Promise<void> {
  healthError.value = '';
  healthLoading.value = true;
  try {
    health.value = await getHealth();
  } catch {
    healthError.value = '暂无法获取后端健康诊断信息';
  } finally {
    healthLoading.value = false;
  }
}

function handleThemeChange(val: string | null): void {
  if (val === 'system' || val === 'light' || val === 'dark') {
    ui.setTheme(val as ThemePreference);
  }
}

async function copyKioskUrl(): Promise<void> {
  try {
    await navigator.clipboard.writeText(kioskUrl.value);
    ui.pushToast('墙屏链接已复制', 'success');
  } catch {
    ui.pushToast('请手动复制墙屏链接', 'info');
  }
}

async function refreshAdminAccess(): Promise<void> {
  try {
    const list = await getDeviceTokens();
    isAdmin.value = true;
    adminTokens.value = list;
    void getAdminMetrics()
      .then((m) => {
        adminMetrics.value = m;
      })
      .catch(() => {});
    if (!discoveryStore.loaded && !discoveryStore.loading) {
      void discoveryStore.fetchDiscovery().catch(() => {});
    }
  } catch (err) {
    if (err instanceof ApiHttpError && err.status === 403) {
      isAdmin.value = false;
      adminTokens.value = [];
      adminMetrics.value = null;
    }
  }
}

function saveConsoleUrl(): void {
  consoleUrlError.value = '';
  const ok = ui.setChargerConsoleUrl(consoleUrlDraft.value);
  if (!ok) {
    consoleUrlError.value = '请输入以 http:// 或 https:// 开头的有效地址';
    return;
  }
  consoleUrlDraft.value = ui.chargerConsoleUrl;
  ui.pushToast(
    ui.chargerConsoleUrl ? '充电桩控制台地址已保存' : '已清除充电桩控制台地址',
    'success',
  );
}

function clearConsoleUrl(): void {
  consoleUrlDraft.value = '';
  saveConsoleUrl();
}

async function logout(): Promise<void> {
  clearToken();
  stopSession();
  await router.replace('/login');
}

function onAssistantSpeakerChange(event: Event): void {
  const select = event.target as HTMLSelectElement;
  assistantStore.setSpeakerTarget(select.value);
}

function saveTerminalId(): void {
  const saved = assistantStore.setTerminalId(terminalIdDraft.value);
  terminalIdDraft.value = saved;
  ui.pushToast(saved ? `已保存本机终端标识：${saved}` : '已清除本机终端标识', 'success');
}

function clearTerminalId(): void {
  terminalIdDraft.value = '';
  saveTerminalId();
}

onMounted(() => {
  void refreshHealth();
  void refreshAdminAccess();
  if (!assistantStore.statusLoaded && !assistantStore.statusLoading) {
    void assistantStore.fetchStatus().catch(() => {});
  }
});
</script>

<template>
  <section class="settings-page">
    <header class="page-head">
      <div>
        <h1>系统设置</h1>
        <p class="page-sub">调整本机显示，管理家庭设备与连接</p>
      </div>
      <ConnectionPill />
    </header>

    <div class="settings-grid">
      <section aria-label="显示与交互">
        <div class="group-head">
          <MdiIcon :path="mdiMonitorDashboard" :size="24" />
          显示与交互
          <small>{{ ui.isNight ? '夜间柔光' : '标准显示' }}</small>
        </div>
        <div class="settings-card">
          <h2>外观主题</h2>
          <SegmentedControl
            :value="ui.theme"
            aria-label="选择颜色主题"
            class="theme-segmented"
            @value-change="handleThemeChange"
          >
            <SegmentedControlIndicator class="theme-indicator" />
            <SegmentedControlItem value="system" class="theme-item">跟随系统</SegmentedControlItem>
            <SegmentedControlItem value="light" class="theme-item">浅色</SegmentedControlItem>
            <SegmentedControlItem value="dark" class="theme-item">深色</SegmentedControlItem>
          </SegmentedControl>
          <hr />
          <label class="night-toggle-row" for="settings-night-switch">
            <span class="night-copy">
              <span class="night-heading">
                <span>夜间生理柔光时段</span>
              </span>
              <span class="hint">
                默认每天 22:00 至次日 07:00 使用柔光配色，墙屏切换为深色。
              </span>
            </span>
            <Switch
              id="settings-night-switch"
              :checked="ui.isNight"
              aria-label="切换夜间生理柔光时段"
              class="sdk-switch"
              @checked-change="ui.setNightPreview"
            >
              <SwitchThumb class="sdk-switch-thumb" />
            </Switch>
          </label>
          <div v-if="ui.nightOverride !== null" class="night-reset">
            <span>已手动{{ ui.isNight ? '开启' : '关闭' }}柔光，刷新后恢复自动。</span>
            <button type="button" @click="ui.setNightPreview(null)">恢复自动</button>
          </div>
        </div>

        <div class="settings-card">
          <h2>墙屏模式</h2>
          <p class="hint">
            固定显示所选房间并申请屏幕常亮。闲置后进入屏保，轻触一次即可唤醒。
          </p>
          <div v-if="roomsStore.rooms.length" class="kiosk-row">
            <label for="kiosk-room">锁定房间</label>
            <select id="kiosk-room" v-model="selectedRoom" class="room-select">
              <option v-for="room in roomsStore.rooms" :key="room.id" :value="room.id">
                {{ room.name }}
              </option>
            </select>
          </div>
          <code class="kiosk-url">{{ kioskUrl }}</code>
          <div class="kiosk-actions">
            <button type="button" class="ghost-btn" @click="copyKioskUrl">复制链接</button>
            <RouterLink :to="kioskPath" class="ghost-btn link-btn">预览墙屏</RouterLink>
          </div>
        </div>

        <div class="settings-card">
          <div class="card-row">
            <h2>AI 管家</h2>
            <span class="hint">
              {{ assistantStore.enabled ? assistantStore.name : '未配置 Gemini' }}
            </span>
          </div>
          <template v-if="assistantStore.enabled">
            <p class="hint tabular-nums">
              今日已用 {{ assistantStore.status?.requests_today ?? 0 }} /
              {{ assistantStore.status?.daily_limit ?? 0 }} 次对话与分析额度
            </p>
            <div v-if="assistantStore.speakerPlayback" class="kiosk-row">
              <label for="assistant-speaker-select">同时在音箱播放</label>
              <select
                id="assistant-speaker-select"
                :value="assistantStore.speakerTarget"
                class="room-select"
                @change="onAssistantSpeakerChange"
              >
                <option value="">仅在本机播放</option>
                <option v-for="player in mediaPlayers" :key="player.alias" :value="player.alias">
                  {{ player.name }}
                </option>
              </select>
            </div>
            <div class="terminal-id-block">
              <label for="assistant-terminal-id" class="terminal-id-label">本机终端标识（唤醒词匹配）</label>
              <form class="console-url-form" @submit.prevent="saveTerminalId">
                <input
                  id="assistant-terminal-id"
                  v-model="terminalIdDraft"
                  type="text"
                  maxlength="64"
                  placeholder="例如：kitchen-tablet"
                  class="console-url-input"
                />
                <button type="submit" class="ghost-btn">保存</button>
                <button
                  v-if="terminalIdDraft || assistantStore.terminalId"
                  type="button"
                  class="ghost-btn"
                  @click="clearTerminalId"
                >
                  清空
                </button>
              </form>
            </div>
            <div class="kiosk-actions">
              <button type="button" class="ghost-btn" @click="assistantStore.openPanel()">
                打开对话
              </button>
            </div>
          </template>
          <p v-else class="hint">
            在后端配置 GEMINI_API_KEY 并重启服务，即可使用语音与文字对话。
          </p>
        </div>

      </section>
      <section aria-label="家庭中枢">
        <div class="group-head">
          <MdiIcon :path="mdiAccessPoint" :size="24" />
          家庭中枢
          <small v-if="isAdmin">管理员</small>
        </div>
        <div class="settings-card">
          <div class="card-row">
            <h2>中枢诊断</h2>
            <Button class="ghost-btn" :disabled="healthBusy" :aria-busy="healthBusy" @click="refreshHealth">
              <span class="refresh-icon" :data-busy="healthBusy"><MdiIcon :path="mdiRefresh" :size="18" /></span>
              <span>刷新</span>
            </Button>
          </div>
          <p v-if="healthError" class="error-text">{{ healthError }}</p>
          <details v-else-if="health" class="diag-details">
            <summary class="diag-summary">
              查看中枢诊断详情 · {{ health.ha_connected ? '智能家居中枢已连接' : '中枢未连接' }}
            </summary>
            <dl class="diag-grid tabular-nums">
              <div>
                <dt>智能家居中枢状态</dt>
                <dd>{{ health.ha_connected ? '已连接' : '未连接' }}</dd>
              </div>
              <div>
                <dt>中枢版本</dt>
                <dd>{{ health.ha_version || '--' }}</dd>
              </div>
              <div>
                <dt>后端已运行</dt>
                <dd>{{ uptimeText }}</dd>
              </div>
              <div>
                <dt>最近中枢事件</dt>
                <dd>{{ formatRelativeTime(health.last_ha_event) || '--' }}</dd>
              </div>
              <div>
                <dt>后端 / 前端重连次数</dt>
                <dd>{{ health.ha_reconnects }} / {{ connection.wsReconnects }}</dd>
              </div>
              <div>
                <dt>指令失败率</dt>
                <dd>{{ failureRate }} ({{ health.calls_failed }}/{{ health.calls_total }})</dd>
              </div>
              <div v-if="ui.tokenName">
                <dt>当前令牌名</dt>
                <dd>{{ ui.tokenName }}</dd>
              </div>
              <div v-if="health.ha_last_error">
                <dt>最近异常</dt>
                <dd class="error-text">{{ health.ha_last_error }}</dd>
              </div>
              <template v-if="adminMetrics">
                <div>
                  <dt>中枢累计断线次数</dt>
                  <dd>{{ adminMetrics.ha_disconnects }}</dd>
                </div>
                <div>
                  <dt>后台调用失败率</dt>
                  <dd>{{ (adminMetrics.call_failure_rate * 100).toFixed(1) }}%</dd>
                </div>
              </template>
            </dl>
            <div v-if="adminMetrics?.rule_durations?.length" class="metrics-rules">
              <p class="metrics-sub">自动化平均耗时（管理员视图）</p>
              <ul class="metrics-rule-list tabular-nums">
                <li v-for="rd in adminMetrics.rule_durations" :key="rd.rule">
                  <span>{{ rd.rule }}</span>
                  <span>{{ rd.count }} 次 · 均值 {{ rd.average_ms.toFixed(1) }} ms / 峰值 {{ rd.max_ms.toFixed(1) }} ms</span>
                </li>
              </ul>
            </div>
          </details>
        </div>

        <div v-if="isAdmin && !discoveryStore.disabled" class="settings-card">
          <div class="card-row">
            <div class="discovery-entry-head">
              <h2>新设备发现</h2>
              <span v-if="discoveryStore.count > 0" class="discovery-count-badge tabular-nums">
                发现 {{ discoveryStore.count }} 个新设备
              </span>
            </div>
            <RouterLink to="/discovery" class="ghost-btn link-btn">管理新设备</RouterLink>
          </div>
          <p class="hint">
            自动发现 Home Assistant 中新配对但尚未添加的设备，管理员确认后立即生效。
          </p>
        </div>

        <DevicePairingSection v-if="isAdmin" :initial-tokens="adminTokens" />

        <div class="settings-card">
          <h2>充电桩控制台链接</h2>
          <p class="hint">
            可选外部管理地址（如局域网充电桩 Web 界面）。留空则不在充电桩详情页显示入口链接。
          </p>
          <form class="console-url-form" @submit.prevent="saveConsoleUrl">
            <label for="charger-console-url" class="sr-only">充电桩控制台地址</label>
            <input
              id="charger-console-url"
              v-model="consoleUrlDraft"
              type="url"
              placeholder="https://192.168.1.50:8080"
              class="console-url-input"
            />
            <button type="submit" class="ghost-btn">保存</button>
            <button v-if="consoleUrlDraft || ui.chargerConsoleUrl" type="button" class="ghost-btn" @click="clearConsoleUrl">
              清空
            </button>
          </form>
          <p v-if="consoleUrlError" class="error-text" role="alert">{{ consoleUrlError }}</p>
        </div>

      </section>
    </div>
    <div class="settings-card footer-card">
      <span class="version-text">版本 v0.1.0</span>
      <Button class="logout-btn" @click="logoutDialogOpen = true">退出登录</Button>
    </div>

    <Dialog v-if="logoutDialogOpen" v-model:open="logoutDialogOpen" presentation="auto">
      <DialogBackdrop class="confirm-backdrop" />
      <DialogContent class="confirm-dialog">
        <DialogTitle class="confirm-title">确认退出登录？</DialogTitle>
        <DialogDescription class="confirm-desc">
          退出后将清除本机保存的访问令牌，下次连接设备中枢需要重新输入令牌或使用快捷链接登录。
        </DialogDescription>
        <div class="confirm-actions">
          <button type="button" class="ghost-btn" @click="logoutDialogOpen = false">取消</button>
          <button type="button" class="logout-btn" @click="logout">确认退出</button>
        </div>
      </DialogContent>
    </Dialog>
  </section>
</template>

<style scoped>
.settings-grid { display: grid; gap: 20px; }
.settings-grid section { display: flex; flex-direction: column; min-width: 0; gap: 14px; }
@media (min-width: 1120px) {
  .settings-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.group-head {
  display: flex;
  align-items: center;
  gap: 12px;
  background: linear-gradient(110deg,#203448,#38566a);
  border-radius: 18px;
  color: white;
  padding: 18px 22px;
  font-size: 17px;
  font-weight: 600;
}
.group-head svg { color: #ffcf89; }
.group-head small { margin-left: auto; font-size: 13px; color: #d4e2eb; font-weight: 400; }
.settings-grid .settings-card { border-radius: 18px; padding: 20px; overflow-wrap: anywhere; }
.settings-card hr { width: 100%; border: none; border-top: 1px solid var(--color-border); margin: 4px 0; }

.settings-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.page-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.page-head h1 {
  font-size: var(--text-page-title);
  font-weight: 600;
}

.page-sub {
  margin-top: var(--space-1);
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
}

.settings-card {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.settings-card h2 {
  font-size: var(--text-base);
  font-weight: 600;
}

.card-row,
.footer-card,
.kiosk-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.discovery-entry-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.discovery-count-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 10px;
  border-radius: var(--radius-pill);
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.footer-card {
  flex-direction: row;
}

.night-reset {
  display: flex; align-items: center; justify-content: space-between;
  gap: 12px; color: var(--color-ink-muted); font-size: var(--text-sm); margin-top: 12px;
}
.night-reset button {
  flex-shrink: 0; min-height: 44px; padding: 0 16px; border-radius: var(--radius-pill);
  color: var(--color-accent-text); background: var(--color-accent-soft); border: 0;
}
.night-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: var(--touch-min);
  cursor: pointer;
}

.night-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.night-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: var(--text-base);
  font-weight: 600;
}

.night-toggle-row :deep([data-slot='switch']) {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 48px;
  height: 28px;
  padding: 3px;
  flex-shrink: 0;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  transition:
    background-color var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out);
}

.night-toggle-row :deep([data-slot='switch'][data-checked]) {
  background: var(--color-accent);
  border-color: var(--color-accent);
}

.night-toggle-row :deep([data-slot='switch-thumb']) {
  display: block;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--color-ink);
  transition:
    transform var(--duration-fast) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out);
}

.night-toggle-row :deep([data-slot='switch'][data-checked] [data-slot='switch-thumb']) {
  transform: translateX(20px);
  background: var(--color-accent-ink);
}

.kiosk-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.settings-card :deep([data-slot='segmented-control']) {
  position: relative;
  display: inline-grid;
  grid-template-columns: repeat(3, 1fr);
  padding: 4px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  isolation: isolate;
}

.settings-card :deep([data-slot='segmented-control-indicator']) {
  position: absolute;
  z-index: -1;
  top: 0;
  left: 0;
  width: var(--segmented-control-indicator-width);
  height: var(--segmented-control-indicator-height);
  transform: translate3d(
    var(--segmented-control-indicator-left, 0px),
    var(--segmented-control-indicator-top, 0px),
    0
  );
  border-radius: var(--radius-xs);
  background: var(--color-surface-active);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-control);
  transition-property: transform;
  transition-duration: var(--duration-base);
  transition-timing-function: var(--ease-out);
}

@media (prefers-reduced-motion: reduce) {
  .settings-card :deep([data-slot='segmented-control-indicator']),
  .night-toggle-row :deep([data-slot='switch']),
  .night-toggle-row :deep([data-slot='switch-thumb']) {
    transition: none;
  }
}

.settings-card :deep([data-slot='segmented-control-indicator']:not([data-visible])) {
  display: none;
}

.settings-card :deep([data-slot='segmented-control-indicator'][data-activation-direction='none']) {
  transition: none;
}

.settings-card :deep([data-slot='segmented-control-item']) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 var(--space-3);
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  font-size: var(--text-sm);
  line-height: 1.2;
  color: var(--color-ink-muted);
  text-box: trim-both cap alphabetic;
}

.settings-card :deep([data-slot='segmented-control-item'][data-checked]) {
  color: var(--color-ink);
  font-weight: 600;
}

.diag-details {
  border-top: 1px solid var(--color-border);
  padding-top: var(--space-3);
}

.diag-summary {
  display: flex;
  align-items: center;
  min-height: var(--touch-min);
  cursor: pointer;
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--color-ink-muted);
}

.diag-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: var(--space-3);
  margin: var(--space-2) 0 0;
}

.diag-grid dt {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.diag-grid dd {
  margin: 2px 0 0;
  font-weight: 600;
  min-width: 0;
  overflow-wrap: anywhere;
}

.hint,
.version-text {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.room-select {
  max-width: 100%;
  min-width: 0;
  min-height: var(--touch-min);
  padding: 10px 36px 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background-color: var(--color-bg-subtle);
  font-size: var(--text-sm);
  line-height: 1.2;
}

.kiosk-url {
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--color-bg-subtle);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  word-break: break-all;
}

.ghost-btn,
.logout-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  font-size: var(--text-sm);
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.ghost-btn > span:not(.refresh-icon) {
  text-box: trim-both cap alphabetic;
}

.logout-btn {
  color: var(--color-danger);
  border-color: var(--color-danger);
}

.error-text {
  color: var(--color-danger);
  font-size: var(--text-sm);
}

.confirm-backdrop {
  position: fixed;
  inset: 0;
  background: var(--color-overlay);
}

.confirm-dialog {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(400px, calc(100vw - 24px));
  padding: 20px;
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
  margin-top: var(--space-2);
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  line-height: 1.5;
}

.confirm-actions {
  margin-top: var(--space-5);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}

.console-url-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.terminal-id-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.terminal-id-label {
  font-size: var(--text-sm);
  font-weight: 500;
}

.console-url-input {
  flex: 1 1 220px;
  min-width: 0;
  min-height: var(--touch-min);
  padding: 10px var(--space-3);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  font-size: var(--text-sm);
  line-height: 1.25;
}

.metrics-rules {
  margin-top: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px solid var(--color-border);
}

.metrics-sub {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  margin-bottom: var(--space-2);
}

.metrics-rule-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.metrics-rule-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
</style>
