<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { createDeviceToken, getDeviceTokens, revokeDeviceToken, setTokenPerson } from '@/api/http';
import type { DeviceTokenInfo, IssuedDeviceToken } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { formatRelativeTime } from '@/composables/useRelativeTime';
import { useUiStore } from '@/stores/ui';
import { copyToClipboard } from '@/utils/clipboard';

const props = defineProps<{
  initialTokens: DeviceTokenInfo[] | null; error: boolean;
}>();

const ui = useUiStore();
const tokens = ref<DeviceTokenInfo[]>(props.initialTokens ?? []);
const deviceNameInput = ref('');
const personInput = ref('');
const editing = ref<number | null>(null);
const personDraft = ref('');
const editError = ref('');
const saving = ref(false);
const createError = ref('');
const creating = ref(false);

const issuedToken = ref<IssuedDeviceToken | null>(null);
const qrSvgData = ref<{ size: number; path: string } | null>(null);
const manualCopyText = ref('');
const isInsecureContext = computed(
  () => typeof window !== 'undefined' && window.isSecureContext === false,
);

const revokeTarget = ref<DeviceTokenInfo | null>(null);
const revoking = ref(false);

watch(
  () => props.initialTokens,
  (next) => {
    tokens.value = next ?? [];
  },
);

const pairingUrl = computed(() => {
  if (!issuedToken.value) return '';
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/?token=${encodeURIComponent(issuedToken.value.token)}`;
});

function validPerson(value: string) {
  return /^[\p{L}\p{N} ._-]{0,32}$/u.test(value);
}
const personHint = '使用者最多 32 字，可用中文、字母、数字、空格和 - _ .';

function editPerson(item: DeviceTokenInfo) {
  editing.value = item.id;
  personDraft.value = item.person ?? '';
  editError.value = '';
  void nextTick(() => document.getElementById('person-' + item.id)?.focus());
}
function finishEditing(id: number) {
  editing.value = null;
  void nextTick(() => document.getElementById('edit-person-' + id)?.focus());
}
async function savePerson(item: DeviceTokenInfo) {
  const person = personDraft.value.trim();
  if (saving.value || item.revoked || editing.value !== item.id) return;
  if (!validPerson(person)) {
    editError.value = personHint;
    return;
  }
  editError.value = '';
  saving.value = true;
  try {
    const updated = await setTokenPerson(item.id, person || null);
    tokens.value = tokens.value.map(row => row.id === item.id ? updated : row);
    finishEditing(item.id);
  } catch {
    editError.value = '使用者未保存，请确认设备仍有效后重试。';
  } finally {
    saving.value = false;
  }
}

async function refreshTokens(): Promise<void> {
  tokens.value = await getDeviceTokens();
}

async function buildQrSvgPath(text: string): Promise<{ size: number; path: string } | null> {
  try {
    const { create } = await import('qrcode');
    const qr = create(text, { errorCorrectionLevel: 'M' });
    const size = qr.modules.size;
    const margin = 3;
    const cmds: string[] = [];
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if (qr.modules.get(y, x)) {
          cmds.push(`M${x + margin} ${y + margin}h1v1h-1z`);
        }
      }
    }
    return {
      size: size + margin * 2,
      path: cmds.join(''),
    };
  } catch {
    return null;
  }
}

async function handleCreateToken(): Promise<void> {
  createError.value = '';
  const trimmed = deviceNameInput.value.trim();
  if (!trimmed) {
    createError.value = '请输入设备名称';
    return;
  }
  if (creating.value) return;
  const person = personInput.value.trim();
  if (!validPerson(person)) {
    createError.value = personHint;
    return;
  }
  creating.value = true;
  try {
    const issued = await createDeviceToken(trimmed, person);
    const url = `${window.location.origin}/?token=${encodeURIComponent(issued.token)}`;
    qrSvgData.value = await buildQrSvgPath(url);
    issuedToken.value = issued;
    deviceNameInput.value = '';
    personInput.value = '';
    const { token: _secret, ...metadata } = issued;
    tokens.value = [metadata, ...tokens.value.filter(row => row.id !== issued.id)];
    await refreshTokens().catch(() => {});
  } catch (err) {
    createError.value = err instanceof Error ? err.message : '生成设备令牌失败';
  } finally {
    creating.value = false;
  }
}

function closeIssuedModal(): void {
  issuedToken.value = null;
  qrSvgData.value = null;
  manualCopyText.value = '';
}

async function copyText(text: string, successTitle: string): Promise<void> {
  if (await copyToClipboard(text)) {
    manualCopyText.value = '';
    ui.pushToast(successTitle, 'success');
  } else {
    manualCopyText.value = text;
    ui.pushToast('无法自动复制，请长按或全选下方文本框手动复制', 'info');
  }
}

function openRevokeConfirm(tokenInfo: DeviceTokenInfo): void {
  revokeTarget.value = tokenInfo;
}

function closeRevokeConfirm(): void {
  if (revoking.value) return;
  revokeTarget.value = null;
}

async function confirmRevoke(): Promise<void> {
  const target = revokeTarget.value;
  if (!target || revoking.value) return;
  revoking.value = true;
  try {
    await revokeDeviceToken(target.id);
    revokeTarget.value = null;
    if (editing.value === target.id) editing.value = null;
    tokens.value = tokens.value.map(row => row.id === target.id ? { ...row, revoked: true } : row);
    ui.pushToast(`已停用设备“${target.name}”的访问令牌`, 'success');
    await refreshTokens().catch(() => {});
  } catch (err) {
    ui.pushToast(err instanceof Error ? err.message : '停用令牌失败', 'error');
  } finally {
    revoking.value = false;
  }
}

function formatDateTime(iso: string | null, relative = true): string {
  if (!iso) return '尚未使用';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const rel = relative && formatRelativeTime(iso);
  const stamp = d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return rel ? `${stamp} (${rel})` : stamp;
}
function revokeDescription(device: DeviceTokenInfo) {
  const last = device.last_used_at ? '最近使用 ' + formatDateTime(device.last_used_at, false) : '尚未使用';
  return `#${device.id} ${device.person || '家庭共用'}，${last}。停用后立即断开，不能恢复。`;
}

import Sheet from '../Sheet.vue';
import ConfirmationDialog from '../ConfirmationDialog.vue';
import { mdiPlus, mdiChevronRight, mdiContentCopy, mdiLink } from '@mdi/js';
const open = defineModel<boolean>('open', { required: true });
defineEmits(['closed','retry']);
const adding = ref(false);
const addButton = ref<HTMLButtonElement>();
function back() {
  if (editing.value !== null) return finishEditing(editing.value);
  adding.value = false;
  createError.value = '';
  void nextTick(() => addButton.value?.focus());
}
const current = computed(() => tokens.value.find(t => t.id === editing.value));
const revoked = computed(() => tokens.value.filter(t => t.revoked));
</script>
<template>
  <Sheet v-model:open="open" :back="!issuedToken && (adding || !!current)" :hide-close="!!issuedToken" @back="back"
    :title="issuedToken?.name || current?.name || (adding ? '新建配对' : '已配对的设备')" @closed="$emit('closed')">
    <template #action>
      <button v-if="!adding && !current && initialTokens && !error" class="detail-round" ref="addButton" aria-label="新建配对" @click="adding = true"><MdiIcon :path="mdiPlus"/></button>
    </template>
    <template v-if="issuedToken">
      <svg v-if="qrSvgData" class="qr-frame" :viewBox="'0 0 '+qrSvgData.size+' '+qrSvgData.size" aria-label="配对二维码" shape-rendering="crispEdges"><path :d="qrSvgData.path" fill="black"/></svg>
      <span class="sr-only" data-testid="one-time-token">{{ issuedToken.token }}</span>
      <p>{{ qrSvgData ? '用这台设备的相机扫一扫。' : '请复制配对链接。' }}关闭后不能再看。</p>
      <div class="list-group">
        <button class="list-row" @click="copyText(issuedToken.token,'令牌已复制')"><MdiIcon :path="mdiContentCopy"/>复制令牌</button>
        <button class="list-row" @click="copyText(pairingUrl,'配对链接已复制')"><MdiIcon :path="mdiLink"/>复制配对链接</button>
      </div>
      <input
        v-if="manualCopyText || isInsecureContext"
        type="text"
        readonly
        class="field mono"
        :value="manualCopyText || pairingUrl"
        aria-label="手动复制内容"
        @focus="($event.target as HTMLInputElement).select()"
      />
    </template>
    <form v-else-if="adding" id="issue" class="pairing-section" @submit.prevent="handleCreateToken">
      <input id="pairing-device-name" v-model="deviceNameInput" class="field" maxlength="48" autocomplete="off" aria-label="新设备名称" placeholder="设备名"/>
      <input v-model="personInput" class="field" maxlength="32" autocomplete="off" aria-label="使用者（选填）" placeholder="使用者（选填）"/>
      <p v-if="createError" role="alert" class="list-error">{{ createError }}</p>
    </form>
    <form v-else-if="current" id="person" @submit.prevent="savePerson(current)">
      <input :id="'person-'+current.id" v-model="personDraft" class="field" maxlength="32" aria-label="使用者" placeholder="使用者"/>
      <p v-if="editError" class="list-error" role="alert">{{ editError }}</p>
      <button type="button" class="list-row list-error" :disabled="saving" @click="openRevokeConfirm(current)">停用这台设备</button>
      <ConfirmationDialog v-if="revokeTarget" :title="'停用“'+revokeTarget.name+'”？'" :description="revokeDescription(revokeTarget)" confirm-label="确认停用" :disabled="revoking" @answer="$event ? confirmRevoke() : closeRevokeConfirm()"/>
    </form>
    <button v-else-if="error" class="list-row list-error" @click="$emit('retry')">暂时无法读取配对列表，重新读取</button>
    <p v-else-if="!tokens.length" class="list-row">还没有设备</p>
    <div v-else class="token-list list-group">
      <button v-for="t in tokens.filter(t=>!t.revoked)" :id="'edit-person-'+t.id" :key="t.id" class="list-row token-item" @click="editPerson(t)">
        <span>{{ t.name }}<span class="sr-only">#{{ t.id }} {{ t.person ? "" : "家庭共用" }}</span><span class="list-sub">{{ t.person ? t.person+'　' : '' }}{{ formatDateTime(t.last_used_at) }}</span></span><MdiIcon class="list-end" :path="mdiChevronRight"/>
      </button>
      <details v-if="revoked.length"><summary class="list-row">已停用<span class="list-end">{{ revoked.length }}<MdiIcon :path="mdiChevronRight"/></span></summary>
        <div v-for="t in revoked" :key="t.id" class="list-row token-item"><span>{{ t.name }}<span class="sr-only">#{{ t.id }}</span><span class="list-sub">{{ t.person }}　{{ formatDateTime(t.last_used_at) }}</span></span></div>
      </details>
    </div>
    <template #footer>
      <button v-if="issuedToken" @click="closeIssuedModal(); back()">完成</button>
      <button v-else-if="adding" form="issue" :disabled="creating">生成</button>
      <button v-else-if="current" form="person" :disabled="saving">保存</button>
    </template>
  </Sheet>
</template>
<style scoped>
.qr-frame { align-self: center; width: min(232px,100%); background: white; border-radius: 20px; padding: 12px; }
.token-item { min-height: 64px; }
.pairing-section { display: grid; gap: 12px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 13px; }
</style>
