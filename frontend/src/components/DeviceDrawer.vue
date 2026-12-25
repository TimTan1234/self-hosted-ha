<script setup lang="ts">
import { onUnmounted, ref } from 'vue';
import { RouterView, useRouter } from 'vue-router';
import Sheet from './Sheet.vue';

const router = useRouter();
const open = ref(true);
const origin = (window.history.state?.position ?? 1) - 1;

// The room accepts clicks during dismissal, including a repeat visit to the same device.
onUnmounted(router.afterEach(to => {
  if (to.name === 'device') open.value = true;
}));

function leave() {
  const delta = origin - (window.history.state?.position ?? origin + 1);
  if (delta < 0) router.go(delta);
  else if (router.currentRoute.value.name === 'device') void router.replace('/');
}
</script>

<template>
  <Sheet v-model:open="open" v-slot="{ stacked }" device title="设备控制" @closed="leave">
    <RouterView v-slot="{ Component, route }">
      <component :is="Component" :key="route.path" drawer :stacked="stacked" @close="open = false" />
    </RouterView>
  </Sheet>
</template>
