<template>
  <div class="bare-shell">
    <a class="skip-link" href="#main-content">跳到主内容</a>
    <main id="main-content" class="main-content" tabindex="-1">
      <slot />
    </main>
  </div>
</template>

<style scoped>
.skip-link {
  position: fixed;
  top: -120px;
  left: var(--space-4);
  z-index: 100;
  display: inline-flex;
  align-items: center;
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-size: var(--text-sm);
  font-weight: 600;
}
.skip-link:focus { top: max(12px, env(safe-area-inset-top, 12px)); }
.bare-shell {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  padding-top: env(safe-area-inset-top, 0px);
}
.main-content {
  flex: 1;
  width: 100%;
  max-width: 1120px;
  margin: 0 auto;
  padding: var(--space-4);
  padding-inline: max(var(--space-4), env(safe-area-inset-left, 0px))
    max(var(--space-4), env(safe-area-inset-right, 0px));
  padding-bottom: calc(var(--space-4) + env(safe-area-inset-bottom, 0px));
}
</style>
