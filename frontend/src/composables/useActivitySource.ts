import { useAutomationsStore } from '@/stores/automations';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';

// Origins are captured by the server at the time of the action. Never resolve
// past events through today's personal labels, which can change or be removed.
export function useActivitySource() {
  const automations = useAutomationsStore();
  const scenes = useScenesStore();
  const schedules = useSchedulesStore();
  const sceneName = (id: string) => scenes.sceneById(id)?.name ?? (scenes.loaded ? '已删除的场景' : id);
  const scheduleName = (id: string) =>
    schedules.scheduleById(id)?.name ?? (schedules.loaded ? '已删除的定时' : id);
  return (source: string) => {
    const split = source.indexOf(':');
    const type = split < 0 ? source : source.slice(0, split);
    const name = split < 0 ? '' : source.slice(split + 1);
    if (type === 'ha' || type === 'state_changed') return '设备状态变化 · 来源未知';
    if (!name) return '其他来源';
    switch (type) {
      case 'user': return '手动操作 · ' + name;
      case 'ai': return 'AI（' + name + '）';
      case 'auto': return '自动场景 · ' + sceneName(name);
      case 'scene': return '场景 · ' + sceneName(name);
      case 'rule': return '自动化：' + automations.displayName(name);
      case 'schedule': return '定时 · ' + scheduleName(name);
      case 'countdown': return '倒计时 · ' + name;
      default: return '其他来源';
    }
  };
}
