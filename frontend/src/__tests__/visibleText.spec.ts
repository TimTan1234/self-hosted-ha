import { expect, it } from 'vitest';
import { parse, NodeTypes, type TemplateChildNode } from '@vue/compiler-dom';

const removed = [
  '已连接', '跨房间', '涉及其他房间', '房间概览', '共 0 台', '台运行', '其他设备运行中',
  '项动作', '项联动动作', '简洁视图', '空间视图', '房间照明', '其他设备', '环境与读数',
  '只读', '已开启', '已关闭', '同步中', '待确认', '等待状态同步', '数据可能已过期',
  'home_assistant_error', 'over_temperature', '彩光模式', '自然光照模式', '当前状态读数', '采样最',
  '最近采样', '按家中时间', '暂无独立电表', '智能家居', '轻触任意位置', '盏灯开启',
  '关闭面板设备', '进入房间', '快捷场景', '常用场景', '本房间场景', '状态同步', '早上好',
  '中午好', '下午好', '晚上好', '夜深了', '亮度调节', '彩色氛围', '运行模式',
  '风速档位', '舒适温度区间', '风感模式', '净化模式', '送风方向', '开合度调节', '最近变化',
  '控制来源', '暂无每周定时', '仅从本系统移除', '将同步更新', '支持 1–64', '按中枢时区', '设备设置与诊断',
  '启用该定时', '指定亮度', '指定色温', '指定风速', '指定预设', '目标亮度', '定时名称',
  '重复星期', '设置结束时间与动作', '跨午夜', '不补跑', '停机期间可能错过了定时', '没有自动补发指令', '请核对影响范围',
  '修改会同步到', '只看异常和运行', '已选设备', '按设备或房间查找', '实测电流', '电流上限', '本次充电量',
  '充电启停', '充电时长限制', '预约延时充电', '自定义延时', '防误触滑动确认', '续航里程', '目标电量上限',
  '常用目标档位', '不限制目标电量', '开启后车辆将持续充至', '设置场景名称', '上次执行成功', '自动已暂停', '已启用规则',
  '需关注规则', '最近运行', '累计', '上次分析', '结合近期习惯', '常用模板', '设备用电',
  '暂未接入', '条记录', '显示与交互', '夜间生理柔光', '锁定房间', '未配置 Gemini', '后端未启用唤醒词',
  '中枢诊断', '一键检查', '上次扫描', '定时轮询', '附属实体', '批量添加', '欢迎回家',
  '开发环境', '防烧屏时钟', '壁纸库', '暂停漂移', '恢复漂移', '想了解家里的什么情况', '今日额度',
];

function visible(node: TemplateChildNode): string {
  if (node.type === NodeTypes.TEXT) return node.content;
  if (node.type === NodeTypes.INTERPOLATION) return node.content.loc.source;
  if (node.type !== NodeTypes.ELEMENT || node.tag === 'title') return '';
  if (node.props.some(p => p.type === NodeTypes.ATTRIBUTE && p.name === 'class' && p.value?.content.split(/\s+/).includes('sr-only'))) return '';
  const labels = node.props.filter(p => node.tag !== 'ValueSlider' && /^(?:name|label|placeholder|description|confirm-label)$/.test(p.type === NodeTypes.DIRECTIVE ? p.arg?.loc.source ?? '' : p.name));
  return labels.map(p => p.loc.source).join(' ') + node.children.map(visible).join('');
}

it('keeps removed copy out of visible templates', () => {
  const matches: string[] = [];
  const files = import.meta.glob('../**/*.vue', { eager: true, query: '?raw', import: 'default' });
  for (const [file, source] of Object.entries(files)) {
    const template = parse(String(source), { parseMode: 'sfc' }).children.find(n => n.type === NodeTypes.ELEMENT && n.tag === 'template');
    if (!template) continue;
    const text = visible(template);
    if (file.endsWith('/RoomStage.vue') || file.endsWith('/GarageStage.vue')) {
      expect(text.match(/其他设备/g)).toHaveLength(1);
      expect(source).toMatch(/<button[^>]*class="other glass-float"[^>]*>其他设备<\/button>/);
      expect(source).toContain('title="其他设备"');
    }
    for (const word of removed) if (text.includes(word)) matches.push(file + ' ' + word);
  }
  expect(matches.sort()).toEqual([
    '../components/RoomStage.vue 其他设备',
    '../components/details/GarageStage.vue 其他设备',
  ]);
});

it('uses consistent quotes and terms in application copy', () => {
  const files = import.meta.glob(['../**/*.{vue,ts}', '!../**/__tests__/**', '!../**/*.spec.ts'], { eager: true, query: '?raw', import: 'default' });
  for (const [file, source] of Object.entries(files)) {
    expect(source, file).not.toMatch(/[「」]|新设备发现|吊销|自动触发|候选设备|终端布局|壁挂终端/);
  }
});
