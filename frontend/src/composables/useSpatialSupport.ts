import { computed, onBeforeUnmount, ref } from 'vue';
import { supportsSpatial } from '@/utils/garage';

// The capability probe itself creates a WebGL context. Share it across route mounts.
export const capable = computed(() => supportsSpatial());

export function useSpatialSupport() {
  const media = window.matchMedia('(min-height: 480px)');
  const tall = ref(media.matches);
  function resize() { tall.value = media.matches; }
  media.addEventListener('change', resize);
  onBeforeUnmount(() => media.removeEventListener('change', resize));
  return computed(() => tall.value && capable.value);
}
