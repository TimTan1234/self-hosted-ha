<script setup lang="ts">
import { Button } from '@ui-sdk/vue/button';
import { Input } from '@ui-sdk/vue/input';
import { computed, nextTick, ref, watch } from 'vue';
import { mdiContentCopy, mdiKeyPlus, mdiTrashCanOutline } from '@mdi/js';
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import { createDeviceToken, getDeviceTokens, revokeDeviceToken, setTokenPerson } from '@/api/http';
import type { DeviceTokenInfo, IssuedDeviceToken } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { formatRelativeTime } from '@/composables/useRelativeTime';
import { useUiStore } from '@/stores/ui';

const props = defineProps<{
  initialTokens: DeviceTokenInfo[];
}>();

const ui = useUiStore();
const tokens = ref<DeviceTokenInfo[]>(props.initialTokens);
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

const revokeTarget = ref<DeviceTokenInfo | null>(null);
const revoking = ref(false);

watch(
  () => props.initialTokens,
  (next) => {
    tokens.value = next;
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
    ui.pushToast(person ? '已更新使用者' : '已改为家庭共用', 'success');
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
}

async function copyText(text: string, successTitle: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    ui.pushToast(successTitle, 'success');
  } catch {
    ui.pushToast('请长按或手动复制文本', 'info');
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
    ui.pushToast(`已吊销设备「${target.name}」的访问令牌`, 'success');
    await refreshTokens().catch(() => {});
  } catch (err) {
    ui.pushToast(err instanceof Error ? err.message : '吊销令牌失败', 'error');
  } finally {
    revoking.value = false;
  }
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '尚未使用';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const rel = formatRelativeTime(iso);
  const stamp = d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return rel ? `${stamp} (${rel})` : stamp;
}
</script>

<template>
  <div class="settings-card pairing-section">
    <div class="card-head">
      <div>
        <h2>设备配对与令牌管理</h2>
      </div>
    </div>

    <form class="create-form" @submit.prevent="handleCreateToken">
      <div class="create-row">
        <label for="pairing-device-name" class="field-label">新设备名称
          <Input id="pairing-device-name" v-model="deviceNameInput" maxlength="48" autocomplete="off"
            placeholder="客厅平板、我的手机" :disabled="creating" class="name-input" />
        </label>
        <label for="pairing-person" class="field-label">使用者（选填）
          <Input id="pairing-person" v-model="personInput" maxlength="32" autocomplete="off" aria-describedby="person-help"
            placeholder="留空表示家庭共用" :disabled="creating" class="name-input" />
        </label>
      </div>
      <p id="person-help" class="hint">使用者只用于 AI 称呼和操作记录，不代表任何权限。共用墙板可以留空。</p>
      <Button type="submit" class="create-btn" :disabled="creating">
        <MdiIcon :path="mdiKeyPlus" :size="18" />
        <span>{{ creating ? '生成中…' : '生成配对令牌' }}</span>
      </Button>
      <p v-if="createError" class="error-text" role="alert">{{ createError }}</p>
    </form>

    <ul v-if="tokens.length" class="token-list">
      <li
        v-for="item in tokens"
        :key="item.id"
        class="token-item"
        :data-revoked="item.revoked || undefined"
      >
        <div class="token-meta">
          <div class="token-title-row">
            <strong>{{ item.name }}</strong>
            <span class="token-id">#{{ item.id }}</span>
            <span class="token-badge" :data-revoked="item.revoked || undefined">
              {{ item.revoked ? '已吊销' : '有效' }}
            </span>
          </div>
          <div v-if="editing !== item.id" class="person-row">
            <span>{{ item.person || '家庭共用' }}</span>
            <Button v-if="!item.revoked" :id="'edit-person-' + item.id" class="edit-btn"
              :disabled="saving" :aria-label="'修改使用者 ' + item.name + ' #' + item.id"
              @click="editPerson(item)">修改使用者</Button>
          </div>
          <form v-else class="person-form" @submit.prevent="savePerson(item)" @keydown.esc.prevent="!saving && finishEditing(item.id)">
            <label :for="'person-' + item.id" class="field-label">使用者
              <Input :id="'person-' + item.id" v-model="personDraft" maxlength="32" autocomplete="off"
                :disabled="saving" placeholder="留空表示家庭共用" class="name-input" />
            </label>
            <p v-if="editError" role="alert" class="error-text">{{ editError }}</p>
            <div class="person-row">
              <Button type="button" class="edit-btn" :disabled="saving" @click="finishEditing(item.id)">取消</Button>
              <Button v-if="personDraft" type="button" class="edit-btn" :disabled="saving"
                @click="personDraft = ''">清空</Button>
              <Button type="submit" class="create-btn" :disabled="saving">
                {{ personDraft.trim() ? '保存使用者' : '设为家庭共用' }}
              </Button>
            </div>
          </form>
          <p class="token-times tabular-nums">
            <span>创建：{{ formatDateTime(item.created_at) }}</span>
            <span>·</span>
            <span>最近使用：{{ formatDateTime(item.last_used_at) }}</span>
          </p>
        </div>

        <button
          v-if="!item.revoked"
          type="button"
          class="revoke-btn"
          :aria-label="'吊销令牌 ' + item.name + ' #' + item.id"
          :disabled="saving"
          @click="openRevokeConfirm(item)"
        >
          <MdiIcon :path="mdiTrashCanOutline" :size="16" />
          <span>吊销</span>
        </button>
      </li>
    </ul>
    <p v-else class="hint">暂无通过系统配对生成的设备令牌。</p>

    <Dialog
      v-if="issuedToken"
      :open="Boolean(issuedToken)"
      presentation="auto"
      @update:open="(v) => !v && closeIssuedModal()"
    >
      <DialogBackdrop class="modal-backdrop" />
      <DialogContent class="modal-dialog" aria-labelledby="issued-token-title">
        <DialogTitle id="issued-token-title" class="modal-title">
          设备「{{ issuedToken.name }}」配对令牌已生成
        </DialogTitle>
        <DialogDescription class="modal-desc warn-note">
          此令牌仅显示这一次，关闭弹窗后将无法再次查看，请立即扫码或复制保存。
        </DialogDescription>

        <div v-if="qrSvgData" class="qr-frame">
          <svg
            class="qr-svg"
            :viewBox="`0 0 ${qrSvgData.size} ${qrSvgData.size}`"
            role="img"
            :aria-label="`设备 ${issuedToken.name} 的配对二维码`"
            shape-rendering="crispEdges"
          >
            <path :d="qrSvgData.path" fill="#151311" />
          </svg>
        </div>

        <div class="secret-box">
          <span class="secret-label">一次性令牌</span>
          <code class="secret-code" data-testid="one-time-token">{{ issuedToken.token }}</code>
          <button
            type="button"
            class="copy-inline-btn"
            @click="copyText(issuedToken.token, '设备令牌已复制')"
          >
            <MdiIcon :path="mdiContentCopy" :size="16" />
            <span>复制令牌</span>
          </button>
        </div>

        <div class="secret-box">
          <span class="secret-label">快捷配对链接</span>
          <code class="secret-code">{{ pairingUrl }}</code>
          <button
            type="button"
            class="copy-inline-btn"
            @click="copyText(pairingUrl, '快捷配对链接已复制')"
          >
            <MdiIcon :path="mdiContentCopy" :size="16" />
            <span>复制链接</span>
          </button>
        </div>

        <div class="modal-actions">
          <button type="button" class="primary-close-btn" @click="closeIssuedModal">
            我已保存并关闭
          </button>
        </div>
      </DialogContent>
    </Dialog>

    <Dialog
      v-if="revokeTarget"
      :open="Boolean(revokeTarget)"
      presentation="auto"
      @update:open="(v) => !v && closeRevokeConfirm()"
    >
      <DialogBackdrop class="modal-backdrop" />
      <DialogContent class="modal-dialog" aria-labelledby="revoke-dialog-title">
        <DialogTitle id="revoke-dialog-title" class="modal-title">
          确认吊销「{{ revokeTarget.name }}」#{{ revokeTarget.id }}？
        </DialogTitle>
        <DialogDescription class="modal-desc">
          {{ revokeTarget.person || '家庭共用' }}，最近使用时间为 {{ formatDateTime(revokeTarget.last_used_at) }}。吊销后将立即断开该令牌的所有连接，其他设备不受影响。该操作不可撤销。
        </DialogDescription>
        <div class="modal-actions">
          <button
            type="button"
            class="ghost-btn"
            autofocus
            :disabled="revoking"
            @click="closeRevokeConfirm"
          >
            取消
          </button>
          <button
            type="button"
            class="danger-confirm-btn"
            :disabled="revoking"
            @click="confirmRevoke"
          >
            {{ revoking ? '吊销中…' : '确认吊销' }}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>

<style scoped>
.card-head h2 {
  font-size: var(--text-base);
  font-weight: 600;
}

.hint {
  margin-top: 2px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.create-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.token-id { color: var(--color-ink-muted); font-size: var(--text-xs); }
.person-form { margin-top: 10px; }
.person-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; font-size: var(--text-sm); overflow-wrap: anywhere; }
.person-form .person-row { margin-top: 8px; }
.edit-btn { background: transparent; min-height: var(--touch-min); border: none;
  padding: 0 4px; color: var(--color-accent-text); font-size: var(--text-sm); font-weight: 600; }
.field-label {
  display: grid;
  min-width: 0;
  gap: 6px;
  flex: 1 1 170px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  font-weight: 500;
}

.create-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.name-input {
  color: var(--color-ink);
  width: 100%;
  min-width: 0;
  min-height: var(--touch-min);
  padding: 10px var(--space-3);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  font-size: var(--text-sm);
  line-height: 1.25;
}

.create-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  border: none;
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
}

.create-btn > span {
  text-box: trim-both cap alphabetic;
}

.create-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.error-text {
  font-size: var(--text-xs);
  color: var(--color-danger);
}

.token-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-top: var(--space-1);
}

.token-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
}

.token-item[data-revoked] {
  opacity: 0.65;
}

.token-meta {
  min-width: 0;
  flex: 1 1 220px;
}

.token-title-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.token-title-row strong {
  font-size: var(--text-sm);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.token-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 8px;
  border-radius: var(--radius-pill);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
  background: var(--color-ok-soft);
  color: var(--color-ok);
}

.token-badge[data-revoked] {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.token-times {
  margin-top: 4px;
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.revoke-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: var(--touch-min);
  padding: 0 14px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-danger);
  background: var(--color-surface);
  color: var(--color-danger);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
}

.revoke-btn > span {
  text-box: trim-both cap alphabetic;
}

.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: var(--color-overlay);
}

.modal-dialog {
  position: fixed;
  z-index: 51;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(440px, calc(100vw - 24px));
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  padding: 20px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border);
  background: var(--color-surface-elevated);
  color: var(--color-ink);
  box-shadow: var(--shadow-sheet);
}

.modal-title {
  font-size: var(--text-lg);
  font-weight: 600;
}

.modal-desc {
  margin-top: var(--space-2);
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  line-height: 1.5;
}

.warn-note {
  color: var(--color-warn);
  font-weight: 500;
}

.qr-frame {
  margin: var(--space-4) auto;
  width: 192px;
  height: 192px;
  padding: 10px;
  border-radius: var(--radius-sm);
  background: #ffffff;
  border: 1px solid var(--color-border);
}

.qr-svg {
  width: 100%;
  height: 100%;
  display: block;
}

.secret-box {
  margin-top: var(--space-3);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.secret-label {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.secret-code {
  padding: 8px 10px;
  border-radius: var(--radius-xs);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  word-break: break-all;
}

.copy-inline-btn {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: var(--touch-min);
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
}

.copy-inline-btn > span {
  text-box: trim-both cap alphabetic;
}

.modal-actions {
  margin-top: var(--space-5);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}

.ghost-btn,
.primary-close-btn,
.danger-confirm-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.primary-close-btn {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-accent-ink);
}

.danger-confirm-btn {
  background: var(--color-danger);
  border-color: var(--color-danger);
  color: var(--color-accent-ink);
}

.ghost-btn:disabled,
.danger-confirm-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
