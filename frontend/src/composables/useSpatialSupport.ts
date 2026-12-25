import { computed, onBeforeUnmount, ref } from 'vue';
import { supportsSpatial } from '@/utils/garage';

export function useSpatialSupport() {
  const media = window.matchMedia('(min-height: 480px)');
  const tall = ref(media.matches);
  function resize() { tall.value = media.matches; }
  media.addEventListener('change', resize);
  onBeforeUnmount(() => media.removeEventListener('change', resize));
  const capable = computed(() => supportsSpatial());
  return computed(() => tall.value && capable.value);
}
