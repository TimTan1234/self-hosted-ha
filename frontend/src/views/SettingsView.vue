<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import { clearToken } from '@/api/auth';
import {
  getMe,
  apiFetch,
  getAdminMetrics,
  getDeviceTokens,
  getHealth,
} from '@/api/http';
import { stopSession } from '@/api/session';
import type { AdminMetrics, DeviceTokenInfo, HealthResponse, HubDiagnostics, TerminalProfile } from '@/api/types';
import ConfirmationDialog from '@/components/ConfirmationDialog.vue';
import { mdiLicense, mdiWeatherNight, mdiMonitor, mdiOpenInNew, mdiPencilOutline, mdiLink, mdiMessageOutline, mdiSpeaker, mdiMicrophoneOutline, mdiTablet, mdiPlus, mdiDevices, mdiPulse, mdiEvStation, mdiLogout, mdiChevronRight, mdiRefresh } from "@mdi/js";
import Sheet from "@/components/Sheet.vue";
import SelectRow from "@/components/controls/SelectRow.vue";
import { nightOptions, lowQuota } from "@/utils/preferences";
import MdiIcon from '@/components/MdiIcon.vue';
import { useMinBusy } from '@/composables/useMinBusy';
import { formatRelativeTime } from '@/composables/useRelativeTime';
import { copyToClipboard } from '@/utils/clipboard';
import { useAssistantStore } from '@/stores/assistant';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useDiscoveryStore } from '@/stores/discovery';
import { useRoomsStore } from '@/stores/rooms';
import { matchLayout } from '@/utils/roomLayouts';
import { garagePair } from '@/utils/garage';
import notices from '@/assets/models/NOTICE.json';
import { sanitizeHttpUrl, type ThemePreference, useUiStore } from '@/stores/ui';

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
  Object.values(devicesStore.byAlias).filter((d) => d.type === 'media_player' && d.available),
);

const health = ref<HealthResponse | null>(null);
const healthError = ref('');
const healthLoading = ref(false);
const healthBusy = useMinBusy(healthLoading);
const logoutDialogOpen = ref(false);
const selectedRoom = ref(roomsStore.rooms[0]?.id ?? '');

const profile = ref<TerminalProfile | null>(null);
const isAdmin = computed(() => profile.value?.admin === true);
const profileError = ref('');
const tokenListError = ref(false);
const diagnostics = ref<HubDiagnostics | null>(null);
const checked = ref(false);
const backup = computed(() => isAdmin.value ? diagnostics.value?.backup : undefined);
const powerConflicts = computed(() => isAdmin.value ? diagnostics.value?.power_conflicts ?? [] : []);
const adminTokens = ref<DeviceTokenInfo[] | null>(null);
const adminMetrics = ref<AdminMetrics | null>(null);
const consoleUrlDraft = ref(ui.chargerConsoleUrl);
const consoleUrlError = ref('');
const terminalIdDraft = ref(assistantStore.terminalId);
const confirmWake = ref(false);

function changeWake(enabled: boolean) {
  if (enabled) confirmWake.value = true;
  else assistantStore.setWakeEnabled(false);
}

function answerWake(approved: boolean) {
  confirmWake.value = false;
  if (approved) assistantStore.setWakeEnabled(true);
}

watch(
  () => roomsStore.rooms,
  (rooms) => {
    if (!selectedRoom.value && rooms.length > 0) {
      selectedRoom.value = rooms[0]!.id;
    }
  },
);

const perfRoom = computed(() => {
  const ids = [ui.kioskRoom, selectedRoom.value, ...roomsStore.rooms.map(r => r.id)];
  return ids.find(id => {
    if (!id) return false;
    const devices = Object.values(devicesStore.byAlias).filter(d => d.room === id);
    const pair = garagePair(devices);
    return pair ? pair.vehicle && pair.charger : matchLayout(id, devices);
  });
});

const perfPath = computed(() => {
  if (!perfRoom.value) return;
  const room = encodeURIComponent(perfRoom.value);
  return ui.kioskMode ? `/?kiosk=1&room=${room}&perf=1` : `/room/${room}?perf=1`;
});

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

const backupLabel = computed(() => {
  const record = backup.value;
  if (record?.status === 'failed') return record.last_success_at ? '失败 ' + checkedTime(record.last_success_at) : '失败';
  return record?.status === 'passed' ? checkedTime(record.last_success_at || record.checked_at) : '没有记录';
});

function checkedTime(stamp?: string | null) {
  if (!stamp || !Number.isFinite(Date.parse(stamp))) return '未知';
  return new Date(stamp).toLocaleString('zh-CN', {
    year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

const checks = computed(() => {
  const d = diagnostics.value;
  const h = health.value;
  const live = connection.wsStatus === 'connected' && !connection.awaitingSnapshot && !connection.usingCachedSnapshot;
  const offline = Object.values(devicesStore.byAlias).filter(device => !device.available).length;
  const synced = live && d?.synced && h?.ha_connected && connection.haConnected;
  return [
    ['本机连接', live ? '正常' : connection.usingCachedSnapshot ? '仅显示缓存' : '等待重连'],
    ['家庭中控', h || d ? '可访问' : '暂时无法访问'],
    ['Home Assistant', h?.ha_last_error === 'HA auth failed' ? '令牌失效' : h ? (h.ha_connected && connection.haConnected ? '正常' : '连接中断') : '未知'],
    ['设备同步', !d ? '未知' : !synced ? '等待同步' : offline ? '已同步，' + offline + ' 台离线' : '已同步'],
    ['断电保护', typeof d?.has_power_conflict !== 'boolean' ? '未知' : d.has_power_conflict
      ? isAdmin.value ? '存在冲突' : '请联系管理员' : '未发现冲突'],
  ] as const;
});

async function refreshHealth(): Promise<void> {
  if (healthLoading.value) return;
  healthLoading.value = true;
  healthError.value = '';
  try {
    const [current, details] = await Promise.all([
      getHealth().catch(() => null),
      apiFetch<HubDiagnostics>('/api/diagnostics').catch(() => null),
      isAdmin.value ? getAdminMetrics().then(m => { adminMetrics.value = m; })
        .catch(() => { adminMetrics.value = null; }) : undefined,
    ]);
    health.value = current;
    diagnostics.value = details;
    checked.value = true;
    if (!current || !details) healthError.value = '部分检查暂时不可用，请稍后重试。';
  } finally {
    healthLoading.value = false;
  }
}

function handleThemeChange(val: string | null): void {
  if (val === 'system' || val === 'light' || val === 'dark') {
    ui.setTheme(val as ThemePreference);
  }
}

const kioskUrlManual = ref(false);

async function copyKioskUrl(): Promise<void> {
  if (await copyToClipboard(kioskUrl.value)) {
    kioskUrlManual.value = false;
    ui.pushToast('墙屏链接已复制', 'success');
  } else {
    kioskUrlManual.value = true;
    ui.pushToast('无法自动复制，请长按或全选下方文本框手动复制', 'info');
  }
}

async function refreshAdminAccess(): Promise<void> {
  try {
    profileError.value = '';
    profile.value = await getMe();
    if (!isAdmin.value) return;
    tokenListError.value = false;
    adminTokens.value = null;
    void getDeviceTokens().then(list => { adminTokens.value = list; }).catch(() => {
      tokenListError.value = true;
    });
    if (!discoveryStore.loaded && !discoveryStore.loading) {
      void discoveryStore.fetchDiscovery().catch(() => {});
    }
  } catch {
    profile.value = null;
    profileError.value = '暂时无法确认本机身份';
    adminTokens.value = null;
    adminMetrics.value = null;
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
}

function clearTerminalId(): void {
  terminalIdDraft.value = '';
  saveTerminalId();
}

onMounted(() => {
  void refreshAdminAccess();
  if (!assistantStore.statusLoaded && !assistantStore.statusLoading) {
    void assistantStore.fetchStatus().catch(() => {});
  }
});
const panel = ref('');
const opened = ref(false);
function show(name: string) {
  panel.value = name;
  opened.value = true;
  consoleUrlError.value = '';
  consoleUrlDraft.value = ui.chargerConsoleUrl;
  terminalIdDraft.value = assistantStore.terminalId;
  if (name === '诊断') void refreshHealth();
}
function save(clear = false) {
  if (panel.value === '本机名称') clear ? clearTerminalId() : saveTerminalId();
  else clear ? clearConsoleUrl() : saveConsoleUrl();
  if (!consoleUrlError.value) opened.value = false;
}
const extra = computed(() => [
  ['版本', health.value?.ha_version || '--'], ['已运行时间', uptimeText.value],
  ['最近事件', formatRelativeTime(health.value?.last_ha_event ?? null) || '--'],
  ['Home Assistant 重连', health.value?.ha_reconnects ?? '--'],
  ['本机重连', connection.wsReconnects],
  ['指令失败率', failureRate.value], ['断线总次数', adminMetrics.value?.ha_disconnects ?? '--'],
  ['今日 AI 用量', assistantStore.status?.requests_today ?? '--'],
  ...(adminMetrics.value?.rule_durations ?? []).map(r => [r.rule, r.average_ms.toFixed(1) + ' ms']),
]);
</script>

<template>
  <section class="settings-page control-page">
    <header class="control-header"><h1>设置</h1></header>
    <div class="segments" role="group" aria-label="选择颜色主题">
      <button v-for="(label, key) in {light:'浅色',dark:'深色',system:'跟随系统'}" :key="key" :aria-pressed="ui.theme === key" @click="handleThemeChange(key)">{{ label }}</button>
    </div>
    <div class="page-group">
      <SelectRow id="settings-night-switch" label="夜间调暗" :icon="mdiWeatherNight" :value="nightOptions.findIndex(o => o.value === ui.nightOverride)"
        @change="ui.setNightPreview(nightOptions[Number(($event.target as HTMLSelectElement).value)]!.value)">
        <option v-for="(o,i) in nightOptions" :key="i" :value="i">{{ o.label }}</option>
      </SelectRow>
    </div>
    <h2 class="page-label">墙屏</h2>
    <div class="page-group">
      <SelectRow id="kiosk-room" label="房间" :icon="mdiMonitor" :value="selectedRoom" @change="selectedRoom = ($event.target as HTMLSelectElement).value">
        <option v-for="room in roomsStore.rooms" :key="room.id" :value="room.id">{{ room.name }}</option>
      </SelectRow>
      <RouterLink v-for="(label,i) in ['打开墙屏','编辑布局']" :key="label" class="list-row" :to="kioskPath + (i ? '&edit=1' : '')">
        <MdiIcon :path="i ? mdiPencilOutline : mdiOpenInNew" />{{ label }}<MdiIcon class="list-end" :path="mdiChevronRight"/>
      </RouterLink>
      <button class="list-row" @click="copyKioskUrl"><MdiIcon :path="mdiLink"/>复制墙屏地址</button>
      <div v-if="kioskUrlManual" class="list-row">
        <input
          type="text"
          readonly
          class="field"
          :value="kioskUrl"
          aria-label="墙屏地址"
          @focus="($event.target as HTMLInputElement).select()"
        />
      </div>
    </div>
    <template v-if="assistantStore.enabled">
      <h2 class="page-label">AI 管家</h2>
      <div class="page-group">
        <button class="list-row" @click="assistantStore.openPanel()"><MdiIcon :path="mdiMessageOutline"/><span class="chat-label">开始对话</span><span class="list-end">{{ lowQuota(assistantStore.status, true) }}<MdiIcon :path="mdiChevronRight"/></span></button>
        <SelectRow v-if="assistantStore.speakerPlayback && mediaPlayers.length" label="同时在音箱播放" :icon="mdiSpeaker" id="assistant-speaker-select" :value="assistantStore.speakerTarget" @change="onAssistantSpeakerChange">
          <option value="">仅本机</option><option v-for="p in mediaPlayers" :key="p.alias" :value="p.alias">{{ p.name }}</option>
        </SelectRow>
        <label v-if="assistantStore.wakeConfigured" class="list-row">
          <MdiIcon :path="mdiMicrophoneOutline"/><span>唤醒词<span v-if="assistantStore.wakeError" class="list-sub list-error" role="alert">{{ assistantStore.wakeError }}</span></span>
          <Switch id="wake-switch" class="sdk-switch list-end" aria-label="唤醒词" :checked="assistantStore.wakeEnabled" @checked-change="changeWake"><SwitchThumb/></Switch>
        </label>
        <button class="list-row" @click="show('本机名称')"><MdiIcon :path="mdiTablet"/>本机名称<span class="list-end"><span>{{ assistantStore.terminalId }}</span><MdiIcon :path="mdiChevronRight"/></span></button>
      </div>
    </template>
    <div v-if="isAdmin && !discoveryStore.disabled" class="page-group">
      <RouterLink class="list-row" to="/discovery"><MdiIcon :path="mdiPlus"/>添加设备<span class="list-end">{{ discoveryStore.count }}<MdiIcon :path="mdiChevronRight"/></span></RouterLink>
    </div>
    <h2 class="page-label">高级</h2>
    <div class="page-group">
      <button class="list-row" @click="show('开源许可')"><MdiIcon :path="mdiLicense"/>开源许可<MdiIcon class="list-end" :path="mdiChevronRight"/></button>
      <button v-if="isAdmin" class="list-row" @click="show('已配对的设备')"><MdiIcon :path="mdiDevices"/>已配对的设备<MdiIcon class="list-end" :path="mdiChevronRight"/></button>
      <button v-if="profileError" class="list-row list-error" @click="refreshAdminAccess">{{ profileError }}，重新读取</button>
      <button class="list-row" @click="show('诊断')"><MdiIcon :path="mdiPulse"/>诊断<MdiIcon class="list-end" :path="mdiChevronRight"/></button>
      <button class="list-row" @click="show('充电桩控制台')"><MdiIcon :path="mdiEvStation"/>充电桩控制台<MdiIcon class="list-end" :path="mdiChevronRight"/></button>
    </div>
    <div class="page-group"><button class="list-row list-error" @click="logoutDialogOpen = true"><MdiIcon :path="mdiLogout"/>退出登录<span class="list-end"><span>{{ profile?.name }}<span class="sr-only"> · {{ profile?.person || "家庭共用" }}</span></span></span></button></div>
    <p class="version-text">v0.1.0</p>
    <ConfirmationDialog v-if="logoutDialogOpen" title="退出登录？" description="这台设备上的令牌会被清除，下次要重新配对。" confirm-label="确认退出" @answer="logoutDialogOpen = false; $event && logout()"/>
    <ConfirmationDialog v-if="confirmWake" positive title="允许本机持续使用麦克风？" description="页面在前台时会持续收音。声音只送到家里的中控检测。进入实时对话后语音才发给 Gemini。" confirm-label="开启唤醒词" @answer="answerWake"/>
    <DevicePairingSection v-if="panel === '已配对的设备' && isAdmin" v-model:open="opened" :initial-tokens="adminTokens" :error="tokenListError" @retry="refreshAdminAccess" @closed="panel = ''; refreshAdminAccess()"/>
    <Sheet v-else-if="panel === '开源许可'" v-model:open="opened" title="开源许可" @closed="panel = ''">
      <section class="notice" v-for="item in notices" :key="item.name">
        <h3><a :href="sanitizeHttpUrl(item.source) ?? undefined" target="_blank" rel="noopener noreferrer">{{ item.name }}</a></h3>
        <p>{{ item.use }} · {{ item.author }}</p>
        <a :href="sanitizeHttpUrl(item.licenseUrl) ?? undefined" target="_blank" rel="noopener noreferrer">{{ item.license }}</a>
        <p v-if="item.changes">{{ item.changes }}</p>
      </section>
    </Sheet>
    <Sheet v-else-if="panel === '诊断'" v-model:open="opened" title="诊断" @closed="panel = ''">
      <template #action><button aria-label="重新检查" class="detail-round" :disabled="healthBusy" @click="refreshHealth"><MdiIcon :class="{ spinning: healthBusy }" :path="mdiRefresh"/></button></template>
      <p v-if="healthError || (health && (!health.ha_connected || !connection.haConnected))" role="alert" class="list-error">{{ healthError || (!isAdmin ? '请先用实体开关，并联系管理员检查连接。' : health?.ha_auth_failed ? '请检查 HA_TOKEN 并重新创建后端容器。' : '请检查 Home Assistant 服务和网络。') }}</p>
      <div v-if="checked" class="list-group checks" :aria-busy="healthLoading" aria-label="家庭中控检查">
        <div v-for="[name,value] in checks" :key="name" class="list-row">{{ name }}<span class="list-end" :class="{ 'list-error': !['正常','可访问','已同步','未发现冲突'].includes(value) }">{{ value }}</span></div>
        <template v-if="isAdmin">
          <div class="list-row">最近备份<span class="list-end" :class="{ 'list-error': backup?.status === 'failed' }">{{ backupLabel }}</span></div>
          <p v-for="warning in powerConflicts" :key="warning" class="list-row list-error">{{ warning }}</p>
          <details><summary class="list-row">更多数据<span class="list-end"><MdiIcon :path="mdiChevronRight"/></span></summary>
            <div v-for="[label,value] in extra" :key="label" class="list-row">{{ label }}<span class="list-end">{{ value }}</span></div>
            <a v-if="perfPath" class="list-row" :href="perfPath">
              3D 流畅度<MdiIcon class="list-end" :path="mdiChevronRight"/>
            </a>
          </details>
        </template>
      </div>
    </Sheet>
    <Sheet v-else-if="panel" v-model:open="opened" :title="panel" focus-input @closed="panel = ''">
      <form id="setting-form" @submit.prevent="save()">
        <input v-if="panel === '本机名称'" v-model="terminalIdDraft" class="field" maxlength="64" aria-label="本机名称" placeholder="本机名称"/>
        <input v-else v-model="consoleUrlDraft" class="field" inputmode="url" placeholder="控制台地址" aria-label="充电桩控制台地址"/>
        <p v-if="consoleUrlError" class="list-error" role="alert">{{ consoleUrlError }}</p>
      </form>
      <button v-if="panel === '本机名称' ? assistantStore.terminalId : ui.chargerConsoleUrl" class="list-row list-error" @click="save(true)">清空</button>
      <template #footer><button form="setting-form">保存</button></template>
    </Sheet>
  </section>
</template>
<style scoped>
.notice a { display: inline-flex; align-items: center; min-height: var(--touch-min); min-width: var(--touch-min); text-decoration: underline; text-underline-offset: 4px; }
.notice + .notice { margin-top: 20px; }
.settings-page { max-width: 680px; margin-inline: auto; gap: 0; }
.control-header { margin-bottom: 16px; }
.page-group + .page-group, .segments + .page-group { margin-top: 16px; }
.list-end { max-width: 56%; }
.version-text { margin-top: 20px; font-size: 15px; text-align: center; color: var(--color-ink-muted); }
.chat-label { white-space: nowrap; }
.checks .list-row { min-height: 48px; justify-content: space-between; }
.checks .list-end { white-space: normal; text-align: right; }
</style>
