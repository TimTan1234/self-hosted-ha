<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { mdiEyeOffOutline, mdiEyeOutline } from '@mdi/js';
import { setToken } from '@/api/auth';
import { ApiHttpError, verifyToken } from '@/api/http';
import { startSession } from '@/api/session';
import MdiIcon from '@/components/MdiIcon.vue';
import HomeLandscape from '@/components/HomeLandscape.vue';
import { useUiStore } from '@/stores/ui';
import { isSafeRedirect } from '@/router';

const ui = useUiStore();
const route = useRoute();
const router = useRouter();

const token = ref('');
const errorMsg = ref('');
const submitting = ref(false);
const showToken = ref(false);
const isDev = import.meta.env.DEV;

function clearError(): void {
  if (errorMsg.value) {
    errorMsg.value = '';
  }
}

async function handleSubmit(): Promise<void> {
  if (submitting.value) return;
  const candidate = token.value.trim();
  if (!candidate) {
    errorMsg.value = '请输入访问令牌';
    return;
  }

  submitting.value = true;
  errorMsg.value = '';
  try {
    await verifyToken(candidate);
    setToken(candidate);
    startSession(candidate);
    const redirect = isSafeRedirect(route.query.redirect) ? route.query.redirect : '/';
    await router.replace(redirect);
  } catch (err) {
    if (err instanceof ApiHttpError && err.status === 401) {
      errorMsg.value = '访问令牌无效，请检查后重试';
    } else if (err instanceof ApiHttpError) {
      errorMsg.value = err.message;
    } else {
      errorMsg.value = '无法连接到家居服务，请检查网络与后端状态';
    }
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <section class="login-page" aria-labelledby="login-heading">
    <div class="login-panel">
      <header class="login-header">
        <HomeLandscape class="login-art" :night="ui.isNight" lit />
        <div>
          <h1 id="login-heading">欢迎回家</h1>
          <p class="login-sub">连接这台设备，管理家中的灯光与日常场景</p>
        </div>
      </header>

      <form class="login-form" novalidate @submit.prevent="handleSubmit">
        <div>
          <label for="login-token" class="field-label">访问令牌</label>
          <div class="password-box" :data-invalid="errorMsg ? '' : undefined">
            <input
              id="login-token"
              v-model="token"
              :type="showToken ? 'text' : 'password'"
              name="token"
              class="password-input"
              autocomplete="current-password"
              required
              placeholder="输入家庭访问令牌"
              autocorrect="off"
              autocapitalize="off"
              spellcheck="false"
              :aria-invalid="errorMsg ? 'true' : undefined"
              :aria-describedby="
                errorMsg ? 'login-token-hint login-token-error' : 'login-token-hint'
              "
              @input="clearError"
            />
            <button
              type="button"
              class="password-toggle"
              :aria-pressed="showToken"
              :aria-label="showToken ? '隐藏访问令牌' : '显示访问令牌'"
              @click="showToken = !showToken"
            >
              <MdiIcon
                :path="showToken ? mdiEyeOffOutline : mdiEyeOutline"
                :size="20"
              />
            </button>
          </div>
          <p id="login-token-hint" class="field-hint">
            令牌会保存在此浏览器，请在可信设备上使用。也可以通过管理员分享的链接登录。
          </p>
          <p v-if="errorMsg" id="login-token-error" class="field-error" role="alert">
            {{ errorMsg }}
          </p>
        </div>

        <button
          type="submit"
          class="submit-btn"
          :disabled="submitting"
          :aria-busy="submitting || undefined"
        >
          {{ submitting ? '正在验证…' : '连接家庭中枢' }}
        </button>

        <p v-if="isDev" class="dev-note">
          开发环境可从后端启动日志查看测试令牌（默认开发栈通常为 <code>dev-token</code>）。
        </p>
      </form>
    </div>
  </section>
</template>

<style scoped>
.login-page {
  min-height: calc(100dvh - var(--space-8));
  display: grid;
  place-items: center;
  padding: var(--space-4);
}

.login-panel {
  width: min(100%, 480px);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  overflow: hidden;
  box-shadow: var(--shadow-tile-active);
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

.login-header {
  --horizon: transparent;
  --sky: #577e9e;
  position: relative;
  isolation: isolate;
  overflow: hidden;
  color: white;
  min-height: 265px;
  padding: 26px 32px;
  background: linear-gradient(#193246, var(--sky) calc(100% - 140px));
}
html[data-circadian="night"] .login-header { --sky: #142334; }
.login-art {
  position: absolute;
  width: 128%;
  max-width: none;
  right: 0;
  bottom: 0;
  z-index: -2;
  mask-image: linear-gradient(transparent, #000 18%);
}
.login-header::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  background: linear-gradient(#142638ee, #14263880 38%, transparent 64%);
}
.login-header h1 { font-size: 32px; font-weight: 600; letter-spacing: .04em; }
.login-sub { margin-top: 6px; font-size: var(--text-sm); color: #f1f6fa; }
@media (min-width: 960px) {
  .login-panel {
    width: min(94%, 922px);
    display: grid;
    grid-template-columns: 1.1fr 1fr;
    gap: 0;
    border-radius: 28px;
  }
  .login-header { min-height: 386px; padding: 42px; }
  .login-header h1 { font-size: 36px; }
  .login-art { width: 134%; }
  .login-form { justify-content: center; padding: 44px; }
}
@media (max-width: 959px) {
  .login-form { padding: 0 24px 28px; }
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.field-label {
  display: block;
  margin-bottom: var(--space-2);
  font-size: var(--text-sm);
  font-weight: 500;
}

.password-box {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  border: 1px solid var(--color-border-control);
  border-radius: var(--radius-sm);
  background: var(--color-bg-subtle);
  padding-inline-start: var(--space-3);
  padding-inline-end: var(--space-1);
  min-height: 48px;
}

.password-box[data-invalid] {
  border-color: var(--color-danger);
}

.password-box:has(input:focus-visible) {
  outline: 2px solid transparent;
  box-shadow: var(--ring-focus);
}

.password-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  padding: 10px 0;
  outline: none;
  font-size: var(--text-base);
  line-height: 1.25;
}

.password-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: var(--touch-min);
  min-height: var(--touch-min);
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-ink-muted);
}

.password-toggle:hover {
  color: var(--color-ink);
  background: var(--color-surface);
}

.field-hint {
  margin-top: var(--space-2);
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.field-error {
  margin-top: var(--space-2);
  font-size: var(--text-sm);
  color: var(--color-danger);
  font-weight: 500;
}

.submit-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: max(48px, var(--touch-min));
  padding: 0 var(--space-4);
  border: none;
  border-radius: var(--radius-sm);
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
  transition: background-color var(--duration-fast) var(--ease-out);
}

@media (prefers-reduced-motion: reduce) {
  .submit-btn {
    transition: none;
  }
}

.submit-btn:hover:not(:disabled) {
  background: var(--color-accent-hover);
}

.submit-btn:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.dev-note {
  font-size: var(--text-xs);
  color: var(--color-ink-subtle);
}

.dev-note code {
  font-family: var(--font-mono);
}
</style>
