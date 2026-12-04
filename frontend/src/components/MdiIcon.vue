<script setup lang="ts">
withDefaults(
  defineProps<{
    path: string;
    size?: number;
    label?: string;
  }>(),
  {
    size: 20,
    label: undefined,
  },
);
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="currentColor"
    :aria-label="label || undefined"
    :aria-hidden="label ? undefined : 'true'"
    :role="label ? 'img' : undefined"
    focusable="false"
  >
    <path :d="path" />
  </svg>
</template>

<style scoped>
svg {
  display: block;
  flex-shrink: 0;
}
</style>
