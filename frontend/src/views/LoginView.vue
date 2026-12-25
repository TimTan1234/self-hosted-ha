<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { mdiHomeVariantOutline, mdiLoading, mdiEyeOffOutline, mdiEyeOutline } from '@mdi/js';
import { setToken } from '@/api/auth';
import { ApiHttpError, verifyToken } from '@/api/http';
import { startSession } from '@/api/session';
import MdiIcon from '@/components/MdiIcon.vue';
import { isSafeRedirect } from '@/router';

const route = useRoute();
const router = useRouter();

const token = ref('');
const errorMsg = ref('');
const submitting = ref(false);
const showToken = ref(false);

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
      errorMsg.value = '连不上中控，请检查网络';
    }
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <section class="login-page" aria-labelledby="login-heading">
      <h1 id="login-heading" class="sr-only">登录</h1>
      <div class="mark glass"><MdiIcon :path="mdiHomeVariantOutline" :size="40"/></div>
      <form class="login-form" novalidate @submit.prevent="handleSubmit">
        <div>
          <label for="login-token" class="sr-only">访问令牌</label>
          <div class="password-box" :data-invalid="errorMsg ? '' : undefined">
            <input
              id="login-token"
              v-model="token"
              :type="showToken ? 'text' : 'password'"
              name="token"
              class="password-input field"
              autocomplete="current-password"
              required
              placeholder="访问令牌"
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
          <MdiIcon v-if="submitting" class="spinning" :path="mdiLoading"/>连接
        </button>
        <p id="login-token-hint">令牌只保存在这台设备上</p>
      </form>
  </section>
</template>
<style scoped>
.login-page { min-height: 100dvh; display: grid; align-content: center; justify-items: center; padding: 24px 24px 60px; gap: 36px; }
.mark {
  width: 88px; height: 88px; border-radius: 50%; display: grid; place-items: center;
  border: 1px solid transparent;
  background:
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--glass-liquid), var(--glass-liquid)) padding-box,
    var(--liquid-rim) border-box;
  box-shadow: var(--liquid-shadow);
}
form { width: min(360px,100%); display: grid; gap: 14px; text-align: center; }
.password-box { position: relative; }
.password-input.field { padding-right: 54px; border-radius: var(--radius-pill); background: var(--groove-bg); box-shadow: var(--groove-shadow); }
[data-invalid] input { border: 1px solid var(--color-danger); }
.password-toggle { position: absolute; inset: 0 0 0 auto; width: 52px; background: none; border: none; color: var(--color-ink-muted); display: grid; place-items: center; }
.submit-btn {
  height: 56px; display: flex; gap: 8px; align-items: center; justify-content: center;
  border-radius: var(--radius-pill); border: none; background: var(--color-ink); color: var(--color-accent-ink);
  font-size: 17px; font-weight: 600; box-shadow: var(--shadow-tile);
}
p { font-size: 15px; color: var(--color-ink-muted); }
.field-error { text-align: left; margin: 6px 16px 0; color: var(--color-danger); }
@media (max-height: 480px) { .login-page { gap: 16px; padding-block: 12px; } }
@media (max-height: 340px) { .mark { display: none; } }
</style>
