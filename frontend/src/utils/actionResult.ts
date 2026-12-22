import { ERROR_MESSAGES, formatErrorMessage } from '@/api/types';

type Devices = Record<string, { name: string }>;

// Device events carry codes. Saved schedules and older scene records carry
// the driver's message, sometimes as a list of per-device failures.
function status(text: string) {
  if (/timeout|timed out|did not answer in time|unconfirmed|状态尚未确认|未收到设备回执|响应超时/i.test(text)) return '待核对';
  if (/superseded|被后续操作替代/.test(text)) return '已替代';
  return '失败';
}

const group = /^(\d+)\/(\d+) actions failed: (.+)$/s;
const separator = /、(?=[^\s()]+ \()/;

export function failureLabel(error?: string | null, message?: string | null) {
  const summary = error?.match(group);
  if (!summary) return status([error, message].join(' '));
  const labels = new Set(summary[3].split(separator).map(status));
  return labels.size === 1 ? [...labels][0] : '未完成';
}

function reason(text: string) {
  if (/^(timeout|timed out after \d+s|Home Assistant did not answer in time)$/i.test(text)) {
    return '等待响应超时，请核对设备状态';
  }
  return Object.hasOwn(ERROR_MESSAGES, text) ? formatErrorMessage(text) : text;
}

export function failureDetail(error: string | null | undefined, devices: Devices, message?: string | null) {
  const summary = error?.match(group);
  if (!summary) return reason(message || error || '执行异常');
  const [, failed, total, details] = summary;
  const items = details.split(separator).map(item => {
    const match = item.match(/^(\S+) \((.*)\)$/s);
    if (!match) return item;
    const [, alias, detail] = match;
    return (devices[alias]?.name || alias) + '（' + reason(detail) + '）';
  });
  return failed + '/' + total + ' 项未完成，' + items.join('、');
}
