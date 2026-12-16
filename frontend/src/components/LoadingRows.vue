<script setup lang="ts">
defineProps<{ label: string }>();
</script>

<template>
  <section class="loading-rows" role="status">
    <p>{{ label }}</p>
    <div v-for="n in 3" :key="n" aria-hidden="true">
      <i/><span/><b/>
    </div>
  </section>
</template>

<style scoped>
.loading-rows { display: grid; gap: 12px; }
p { color: var(--color-ink-muted); font-size: var(--text-sm); }
.loading-rows div {
  display: grid;
  grid-template-columns: 42px 1fr 68px;
  gap: 16px;
  align-items: center;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  padding: 19px;
  border-radius: var(--radius-lg);
}
i, b, span::before, span::after {
  display: block;
  border-radius: 12px;
  background: color-mix(in srgb, var(--color-ink-muted) 15%, transparent);
}
i { height: 42px; }
b { height: 26px; border-radius: 20px; }
span::before, span::after { content: ''; width: min(42%, 230px); height: 12px; }
span::after { margin-top: 10px; width: min(70%, 340px); opacity: .6; height: 9px; }
div:nth-of-type(2) span::before { width: min(65%, 320px); }
@media (prefers-reduced-motion: no-preference) {
  i, span, b { animation: breathe 1.6s ease-in-out infinite alternate; }
  @keyframes breathe { to { opacity: .5; } }
}
</style>
