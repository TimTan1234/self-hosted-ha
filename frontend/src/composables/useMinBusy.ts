import { onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';

/**
 * Busy flag that, once on, stays on for at least `minMs`.
 * Keeps a refresh indicator from flashing when the request returns in a few milliseconds.
 */
export function useMinBusy(source: MaybeRefOrGetter<boolean>, minMs = 600) {
  const busy = ref(toValue(source));
  let since = busy.value ? Date.now() : 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  watch(
    () => toValue(source),
    (on) => {
      clearTimeout(timer);
      if (on) {
        if (!busy.value) since = Date.now();
        busy.value = true;
        return;
      }
      timer = setTimeout(() => {
        busy.value = false;
      }, Math.max(0, minMs - (Date.now() - since)));
    },
  );
  onScopeDispose(() => clearTimeout(timer));
  return busy;
}
