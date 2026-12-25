import { computed, onUnmounted, ref, toValue, type MaybeRefOrGetter } from 'vue';

let rtfInstance: Intl.RelativeTimeFormat | undefined;
// Building the formatter loads ICU data, so defer it until a value needs formatting.
const rtf = {
  format: (value: number, unit: Intl.RelativeTimeFormatUnit) =>
    (rtfInstance ??= new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' })).format(value, unit).replace(/(\d)(?=[^\d\s])/, '$1 '),
};

export function formatRelativeTime(
  iso: string | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';

  const diffSeconds = (ts - nowMs) / 1000;
  const abs = Math.abs(diffSeconds);

  if (abs < 10) return '刚刚';
  if (abs < 60) return rtf.format(Math.round(diffSeconds), 'second');
  if (abs < 3600) return rtf.format(Math.round(diffSeconds / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(diffSeconds / 3600), 'hour');
  if (abs < 86_400 * 30) return rtf.format(Math.round(diffSeconds / 86_400), 'day');

  const date = new Date(ts);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

const sharedNow = ref(Date.now());
let activeSubscribers = 0;
let sharedTimer: ReturnType<typeof setInterval> | null = null;

export function useNow(refreshMs = 30_000) {
  activeSubscribers += 1;
  if (sharedTimer === null) {
    sharedNow.value = Date.now();
    sharedTimer = setInterval(() => {
      sharedNow.value = Date.now();
    }, refreshMs);
  }

  onUnmounted(() => {
    activeSubscribers = Math.max(0, activeSubscribers - 1);
    if (activeSubscribers === 0 && sharedTimer !== null) {
      clearInterval(sharedTimer);
      sharedTimer = null;
    }
  });

  return sharedNow;
}

export function useRelativeTime(
  source: MaybeRefOrGetter<string | null | undefined>,
  refreshMs = 30_000,
) {
  const now = useNow(refreshMs);
  return computed(() => formatRelativeTime(toValue(source), now.value));
}
